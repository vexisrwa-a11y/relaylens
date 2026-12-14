#!/usr/bin/python3 -I
# -*- coding: utf-8 -*-
"""把检测站绑定到域名（改 nginx 配置，需要 root）。

  整个域名给检测站（推荐）：
      sudo python3 -I deploy/bind_domain.py host www.example.com [--relay-url https://example.com]
  挂在现有站点的子路径下：
      sudo python3 -I deploy/bind_domain.py path www.example.com /check
  撤销上一次绑定：
      sudo python3 -I deploy/bind_domain.py undo
  只看会改什么、不动任何文件（不需要 root）：
      python3 -I deploy/bind_domain.py plan host www.example.com
      python3 -I deploy/bind_domain.py plan path www.example.com /check

做的事情：
  1. 先确认现有配置能通过 nginx -t、检测站在本机是健康的，否则什么都不改；
  2. 把要改的文件备份到 /var/backups/relaylens-nginx/<时间>/；
  3. host 模式：把这个域名从原来那个 HTTPS server 块的 server_name 里摘出来（80 端口的跳转块不动），
     新建一个只服务这个域名的 server 块，证书沿用原来那个块的；
     path 模式：在服务这个域名的 HTTPS server 块里加一行 include，把 /子路径/ 反代到检测站；
  4. nginx -t 通过才 reload；不通过，或 reload 之后访问验证失败，自动恢复原样；
  5. 记下改动，之后 undo 可以原样撤销。

只用 Python 标准库。测试时可以用环境变量把它指到一份沙箱配置上（RL_NGINX_DIR 等，见 Env 类）。
"""
import argparse
import datetime
import difflib
import json
import os
import re
import shlex
import shutil
import socket
import ssl
import subprocess
import sys

HERE = os.path.dirname(os.path.realpath(__file__))
MARK = '验站 RelayLens'
DOMAIN_RE = re.compile(r'^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$')
PATH_RE = re.compile(r'^/[a-z0-9][a-z0-9_-]{0,31}$')
SSL_DIRECTIVES = {
    'ssl_certificate', 'ssl_certificate_key', 'ssl_dhparam', 'ssl_trusted_certificate', 'ssl_protocols', 'ssl_ciphers',
    'ssl_prefer_server_ciphers', 'ssl_session_cache', 'ssl_session_timeout', 'ssl_session_tickets', 'ssl_stapling', 'ssl_stapling_verify',
}


class Fail(Exception):
    """可以直接说给使用者听的错误。"""


class Env:
    """运行环境。默认值对应真实系统；RL_* 环境变量只在沙箱测试里用。"""

    def __init__(self):
        e = os.environ.get
        self.nginx_dir = e('RL_NGINX_DIR', '/etc/nginx')
        self.nginx_cmd = shlex.split(e('RL_NGINX_CMD', '')) or [shutil.which('nginx') or '/usr/sbin/nginx']
        self.reload_cmd = shlex.split(e('RL_NGINX_RELOAD', '')) or ['systemctl', 'reload', 'nginx']
        self.backup_dir = e('RL_BACKUP_DIR', '/var/backups/relaylens-nginx')
        self.log_dir = e('RL_LOG_DIR', '/var/log/nginx')
        self.verify_host = e('RL_VERIFY_HOST', '127.0.0.1')
        self.state_file = os.path.join(self.backup_dir, 'state.json')

    def path(self, *parts):
        return os.path.join(self.nginx_dir, *parts)


def statements(text):
    """把 nginx 配置切成语句，规则照着 nginx 自己的词法分析器来。

    产出 (kind, tokens, first_line, last_line)，kind 是 ';'（普通指令）、'{'（块开始）、'}'（块结束）。
    引号和 # 只在一个词的开头才有特殊含义；词中间的 ${var} 不算块。
    """
    out, tokens, cur = [], [], None
    first = line = 0
    i, n = 0, len(text)
    variable = False

    def unescape(c):
        # 和 nginx 一样：反斜杠只吃掉引号和它自己，\t \r \n 变成控制字符，其余原样保留（正则里的 \d、\. 不能丢）
        if c in '"\'\\':
            return c
        return {'t': '\t', 'r': '\r', 'n': '\n'}.get(c, '\\' + c)

    def end_token():
        nonlocal cur
        if cur is not None:
            tokens.append(''.join(cur))
            cur = None

    def emit(kind):
        nonlocal tokens
        out.append((kind, tokens, first if tokens else line, line))
        tokens = []

    while i < n:
        ch = text[i]
        if cur is None:  # 词的开头
            if ch == '\n':
                line += 1
            elif ch in ' \t\r':
                pass
            elif ch == '#':
                while i < n and text[i] != '\n':
                    i += 1
                continue
            elif ch in ';{}':
                emit(ch)
            elif ch in '"\'':
                if not tokens:
                    first = line
                quote, buf = ch, []
                i += 1
                while i < n and text[i] != quote:
                    if text[i] == '\\' and i + 1 < n:
                        i += 1
                        buf.append(unescape(text[i]))
                    else:
                        buf.append(text[i])
                    line += text[i] == '\n'
                    i += 1
                tokens.append(''.join(buf))
            else:
                if not tokens:
                    first = line
                cur = [ch]
                variable = ch == '$'
        else:  # 词的中间
            if ch == '{' and variable:
                cur.append(ch)
                variable = False
            elif ch == '\\' and i + 1 < n:
                cur.append(unescape(text[i + 1]))
                line += text[i + 1] == '\n'
                i += 1
                variable = False
            elif ch in ' \t\r\n':
                end_token()
                line += ch == '\n'
            elif ch in ';{':
                end_token()
                emit(ch)
            else:
                cur.append(ch)
                variable = ch == '$'
        i += 1
    return out


def listen_port(args):
    """listen 指令监听的端口；unix 套接字返回 None。"""
    a = args[0] if args else ''
    if a.startswith('unix:'):
        return None
    if a.isdigit():
        return int(a)
    m = re.search(r':(\d+)$', a)
    if m and (a.startswith('[') and ']:' in a or not a.startswith('[')):
        return int(m.group(1))
    return 80


def parse_servers(text):
    """找出文本里所有 server 块，以及每个块自己那一层的 listen / server_name / ssl / location / include。"""
    servers, stack = [], []
    for kind, tokens, first, last in statements(text):
        head = tokens[0] if tokens else ''
        top = stack[-1] if stack else None
        if kind == '{':
            loc = tokens[1:] if top is not None and top['head'] == 'server' and head == 'location' else None
            stack.append({'head': head if len(tokens) == 1 or head != 'server' else '', 'start': first, 'loc': loc, 'listens': [], 'names': [], 'ssl': [], 'locations': [], 'includes': []})
        elif kind == '}':
            if stack:
                block = stack.pop()
                block['end'] = last
                if block['head'] == 'server':
                    servers.append(block)
                elif block['loc'] is not None and stack:
                    stack[-1]['locations'].append((block['loc'], block['start'], last))
        elif top is not None and top['head'] == 'server':
            if head == 'listen':
                top['listens'].append((tokens[1:], first))
            elif head == 'server_name':
                top['names'].append((tokens[1:], first, last))
            elif head in SSL_DIRECTIVES or (head == 'include' and re.search(r'ssl|letsencrypt', ' '.join(tokens[1:]))):
                top['ssl'].append((first, last))
            if head == 'include':
                top['includes'].append((tokens[1:], first))
    return servers


def is_https(server):
    return any('ssl' in args[1:] or listen_port(args) == 443 for args, _ in server['listens'])


def all_names(server):
    return [n for names, _, _ in server['names'] for n in names]


def serves(server, domain):
    """这个块的 server_name 是否覆盖 domain：'exact'、'wildcard' 或 None。"""
    names = all_names(server)
    if domain in names:
        return 'exact'
    for n in names:
        if n.startswith('*.') and domain.endswith(n[1:]):
            return 'wildcard'
        if n.startswith('.') and (domain == n[1:] or domain.endswith(n)):
            return 'wildcard'
    return None


def run(cmd, timeout=60):
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=timeout)
        return p.returncode, p.stdout.decode('utf-8', 'replace')
    except (OSError, subprocess.TimeoutExpired) as e:
        return 127, str(e)


def loaded_files(env, strict):
    """nginx 实际会加载的配置文件（真实路径，去重）。

    有权限时问 nginx 自己（nginx -T 的输出里带着每个文件的路径）；
    没权限（plan 模式）就按 Debian / Ubuntu 的惯例目录去找。
    """
    code, out = run(env.nginx_cmd + ['-T'])
    files = re.findall(r'^# configuration file (.+):$', out, re.M) if code == 0 else []
    if not files:
        if strict:
            tail = '\n'.join(out.strip().splitlines()[-12:])
            raise Fail('现有的 nginx 配置本身没有通过检查（nginx -T），先把它修好再来绑定。nginx 的输出：\n' + tail)
        files = [env.path('nginx.conf')]
        for sub, pattern in (('conf.d', r'\.conf$'), ('sites-enabled', r'')):
            d = env.path(sub)
            if os.path.isdir(d):
                files += [os.path.join(d, f) for f in sorted(os.listdir(d)) if re.search(pattern, f)]
    seen, result = set(), []
    for f in files:
        real = os.path.realpath(f)
        if real not in seen and os.path.isfile(real):
            seen.add(real)
            result.append(real)
    return result


def read(path):
    with open(path, encoding='utf-8', errors='surrogateescape') as f:
        return f.read()


def write_keep_meta(path, text):
    """原地改写：保留文件的属主、权限，以及指向它的符号链接。"""
    with open(path, 'r+', encoding='utf-8', errors='surrogateescape') as f:
        f.seek(0)
        f.write(text)
        f.truncate()
        f.flush()
        os.fsync(f.fileno())


# ───────────────────────────── 生成的配置 ─────────────────────────────

SITE_TPL = '''# {mark} —— {domain}
# 由 {script} 生成（{ts}）。不要手改；撤销绑定：sudo python3 -I {script} undo
server {{
{listens}
    server_name {domain};

{ssl}

    add_header Strict-Transport-Security "max-age=31536000" always;
{wellknown}{moved}
    location / {{
        proxy_pass http://{upstream};
        include {proxy_snippet};
        proxy_set_header X-Forwarded-Prefix "";
    }}

    access_log {log_dir}/relaylens.access.log;
    error_log  {log_dir}/relaylens.error.log;
}}
'''

MOVED_TPL = '''
    # 这个域名以前是中转站入口：还在用旧地址调 API 的客户端会收到一条看得懂的报错，而不是莫名其妙的 404
    location ~ ^/(v1|v1beta)(/|$) {{
        default_type application/json;
        return 404 '{{"type":"error","error":{{"type":"not_found_error","message":"{domain} is now an API relay audit station. The API endpoint has moved to {relay_url} (API 地址已改为 {relay_url})"}}}}';
    }}
'''

LOCATION_TPL = '''# {mark} —— 挂在 {domain}{path}/ 下
# 由 {script} 生成（{ts}）。不要手改；撤销绑定：sudo python3 -I {script} undo
location = {path} {{ return 301 {path}/; }}
location ^~ {path}/ {{
    proxy_pass http://{upstream}/;
    include {proxy_snippet};
    # 告诉检测站自己挂在哪个子路径下（导出的报告里指回检测站的链接要用）
    proxy_set_header X-Forwarded-Prefix {path};
}}
'''


UNREADABLE = []  # 预览模式下因为没有权限而没能检查的配置文件


class Plan:
    def __init__(self, mode, domain, path=None):
        self.mode, self.domain, self.path = mode, domain, path
        self.edits = []      # [(文件, 新内容, [操作])]
        self.creates = []    # [(路径, 内容)]；内容是 ('link', 目标) 时建符号链接
        self.removes = []    # undo 时要删掉的文件
        self.verify = None   # (端口, SNI, 路径)：绑定后这里必须返回检测站的健康检查
        self.unchanged = []  # [(端口, SNI, 路径)]：绑定前后状态码必须一样
        self.notes = []


def https_blocks_for(env, domain, strict):
    """所有覆盖 domain 的 HTTPS server 块：[(文件, 文本, 块, 'exact'|'wildcard')]，精确匹配排在前面。"""
    found = []
    for f in loaded_files(env, strict):
        try:
            text = read(f)
        except OSError as e:
            if strict:
                raise Fail('读不了 %s：%s' % (f, e))
            if f not in UNREADABLE:
                UNREADABLE.append(f)  # 预览模式没有 root 权限：跳过，并在预览里说明
            continue
        for s in parse_servers(text):
            how = serves(s, domain)
            if how and is_https(s):
                found.append((f, text, s, how))
    found.sort(key=lambda x: x[3] != 'exact')
    return found


def https_port(server):
    for args, _ in server['listens']:
        p = listen_port(args)
        if p and ('ssl' in args[1:] or p == 443):
            return p
    return 443


def common_creates(env):
    out = []
    for name, sub in (('relaylens-common.conf', 'conf.d'), ('relaylens-proxy.conf', 'snippets')):
        out.append((env.path(sub, name), read(os.path.join(HERE, 'nginx', name))))
    return out


def tpl_vars(env, domain, upstream):
    return {
        'mark': MARK, 'domain': domain, 'upstream': upstream, 'log_dir': env.log_dir,
        'script': os.path.join(HERE, 'bind_domain.py'), 'proxy_snippet': env.path('snippets', 'relaylens-proxy.conf'),
        'ts': datetime.datetime.now().strftime('%Y-%m-%d %H:%M'),
    }


def plan_host(env, domain, upstream, relay_url=None, cert=None, key=None, strict=True):
    plan = Plan('host', domain)
    blocks = https_blocks_for(env, domain, strict)
    exact = [b for b in blocks if b[3] == 'exact']
    source = blocks[0] if blocks else None
    wellknown = []

    # 1) 把域名从原来的 HTTPS 块里摘出来（同一个文件里可能有多个块，按文件归并）
    by_file = {}
    for f, text, s, _ in exact:
        lines = by_file.setdefault(f, {'lines': text.split('\n'), 'ops': []})
        if len(all_names(s)) < 2:
            raise Fail('%s 里有一个 HTTPS 站点只服务 %s 这一个域名（第 %d 行起）。\n这种情况需要你先决定那个站点的去留（停用它，或给它换个域名），脚本不会替你整站下线。' % (f, domain, s['start'] + 1))
        for names, first, last in s['names']:
            if domain not in names:
                continue
            if first != last:
                raise Fail('%s 第 %d 行的 server_name 写成了多行，脚本不敢自动改。请手动把 %s 从里面删掉后重试。' % (f, first + 1, domain))
            old = lines['lines'][first]
            new = re.sub(r'\s+' + re.escape(domain) + r'(?=[\s;])', '', old, count=1)
            if new == old:
                raise Fail('%s 第 %d 行：没能从 server_name 里定位到 %s，请手动处理。' % (f, first + 1, domain))
            lines['lines'][first] = new
            lines['ops'].append({'kind': 'replace', 'line': first, 'old': old, 'new': new})
        plan.unchanged += [(https_port(s), n, '/') for n in all_names(s) if n != domain and DOMAIN_RE.match(n)][:2]
    for f, v in by_file.items():
        new_text = '\n'.join(v['lines'])
        still = [s for s in parse_servers(new_text) if is_https(s) and serves(s, domain) == 'exact']
        if still:
            raise Fail('改完之后 %s 里仍然有 HTTPS 块声明了 %s，放弃。' % (f, domain))
        plan.edits.append((f, new_text, v['ops']))

    # 2) 新站点的 listen 与证书：沿用原来那个块的写法
    if source:
        f, text, s, how = source
        src_lines = text.split('\n')
        listens = []
        for args, _ in s['listens']:
            p = listen_port(args)
            if p and ('ssl' in args[1:] or p == 443):
                item = 'listen %s;' % ' '.join([args[0]] + [a for a in args[1:] if a in ('ssl', 'http2')])
                if item not in listens:
                    listens.append(item)
        ssl_lines = []
        for first, last in s['ssl']:
            for i in range(first, last + 1):
                if src_lines[i].strip() not in ssl_lines:
                    ssl_lines.append(src_lines[i].strip())
        port = https_port(s)
        # 证书续期（ACME）等校验请求走 /.well-known/：原来的块怎么处理，新块照搬，否则换绑之后证书会续不上
        for tokens, first, last in s['locations']:
            if not (tokens and tokens[-1].startswith('/.well-known/')):
                continue
            block = [l for l in src_lines[first:last + 1]]
            if block[0].lstrip().startswith('location') and block[-1].rstrip().endswith('}'):
                pad = min(len(l) - len(l.lstrip()) for l in block if l.strip())
                wellknown.append('\n'.join('    ' + l[pad:] if l.strip() else '' for l in block))
            else:
                plan.notes.append('%s 第 %d 行的 %s 没能照搬到新站点（写法不是独立成行的 location 块），如果证书续期依赖它，请手动补上。' % (f, first + 1, tokens[-1]))
        if wellknown:
            plan.notes.append('照搬了原 server 块里 /.well-known/ 下的 %d 个 location（证书续期校验用）。' % len(wellknown))
        plan.notes.append('证书与 listen 写法沿用 %s 里原来服务 %s 的 server 块（%s）。' % (f, domain, '精确匹配' if how == 'exact' else '通配匹配'))
    else:
        if not (cert and key):
            raise Fail('现有配置里没有任何 HTTPS 站点覆盖 %s，不知道该用哪张证书。\n请用 --cert 和 --key 指定证书和私钥的路径（例如 /etc/letsencrypt/live/%s/fullchain.pem 与 privkey.pem）。' % (domain, domain))
        listens, ssl_lines, port = ['listen 443 ssl http2;', 'listen [::]:443 ssl http2;'], [], 443
    if cert and key:
        ssl_lines = [l for l in ssl_lines if not re.match(r'ssl_certificate(_key)?\s', l)]
        ssl_lines = ['ssl_certificate %s;' % cert, 'ssl_certificate_key %s;' % key] + ssl_lines
    if not any(re.match(r'ssl_certificate\s', l) for l in ssl_lines) or not any(re.match(r'ssl_certificate_key\s', l) for l in ssl_lines):
        raise Fail('没能从原来的 server 块里找到证书设置，请用 --cert 和 --key 指定。')

    v = tpl_vars(env, domain, upstream)
    moved = MOVED_TPL.format(domain=domain, relay_url=relay_url) if relay_url else ''
    site = SITE_TPL.format(listens='\n'.join('    ' + l for l in listens), ssl='\n'.join('    ' + l for l in ssl_lines), moved=moved, wellknown=''.join('\n%s\n' % w for w in wellknown), **v)
    name = 'relaylens-%s.conf' % domain
    plan.creates += common_creates(env)
    if os.path.isdir(env.path('sites-enabled')) and os.path.isdir(env.path('sites-available')):
        plan.creates.append((env.path('sites-available', name), site))
        plan.creates.append((env.path('sites-enabled', name), ('link', env.path('sites-available', name))))
    else:
        # 只有 conf.d 的布局：文件名排到最后，免得新站点因为加载得早而变成 443 端口的默认站点
        plan.creates.append((env.path('conf.d', 'zz-' + name), site))
    plan.verify = (port, domain, '/healthz')
    return plan


def plan_path(env, domain, path, upstream, strict=True):
    plan = Plan('path', domain, path)
    blocks = https_blocks_for(env, domain, strict)
    if not blocks:
        raise Fail('现有配置里没有找到为 %s 提供 HTTPS 的 server 块，没法挂子路径。可以改用 host 模式。' % domain)
    best = [b for b in blocks if b[3] == blocks[0][3]]
    if len(best) > 1:
        raise Fail('有 %d 个 HTTPS server 块都声明了 %s（%s），不确定该改哪一个。' % (len(best), domain, '、'.join(sorted({b[0] for b in best}))))
    f, text, s, _ = best[0]
    for tokens, first, _ in s['locations']:
        target = tokens[-1] if tokens else ''
        if target == path or target.startswith(path + '/'):
            raise Fail('%s 第 %d 行已经有一个 location 占用了 %s，换一个子路径。' % (f, first + 1, path))
    if not s['names']:
        raise Fail('%s 第 %d 行起的 server 块没有 server_name，脚本不敢改。' % (f, s['start'] + 1))
    lines = text.split('\n')
    anchor = s['names'][-1][2]
    indent = re.match(r'\s*', lines[s['names'][-1][1]]).group(0)
    snippet = env.path('snippets', 'relaylens-location.conf')
    inserted = '%sinclude %s;  # %s' % (indent, snippet, MARK)
    lines.insert(anchor + 1, inserted)
    plan.edits.append((f, '\n'.join(lines), [{'kind': 'insert', 'line': anchor + 1, 'text': inserted}]))
    plan.creates += common_creates(env)
    plan.creates.append((snippet, LOCATION_TPL.format(path=path, **tpl_vars(env, domain, upstream))))
    port = https_port(s)
    plan.verify = (port, domain, path + '/healthz')
    plan.unchanged = [(port, domain, '/')]
    plan.notes.append('子路径挂在 %s 里服务 %s 的 HTTPS server 块上；这个块的其他域名（%s）同样能通过 %s/ 访问检测站。' % (f, domain, '、'.join(n for n in all_names(s) if n != domain) or '无', path))
    return plan


def show_plan(plan):
    print('模式：%s    域名：%s%s' % ({'host': '整个域名', 'path': '子路径', 'undo': '撤销绑定'}[plan.mode], plan.domain, plan.path or ''))
    for note in plan.notes:
        print('  · ' + note)
    if UNREADABLE:
        print('  · 预览时没有权限读这些文件，没有检查它们（正式执行时会一并检查）：%s' % '、'.join(UNREADABLE))
    for f, new_text, _ in plan.edits:
        print('\n修改 %s：' % f)
        diff = difflib.unified_diff(read(f).split('\n'), new_text.split('\n'), 'before', 'after', lineterm='', n=1)
        for line in list(diff)[2:]:
            print('    ' + line)
    for p, content in plan.creates:
        if isinstance(content, tuple):
            print('\n新建符号链接 %s -> %s' % (p, content[1]))
        else:
            print('\n新建 %s（%d 行）%s' % (p, content.count('\n'), '：' if 'server {' in content or 'location' in content else ''))
            if 'server {' in content or content.lstrip().startswith('# %s —— 挂在' % MARK):
                print('\n'.join('    ' + l for l in content.rstrip('\n').split('\n')))
    for p in plan.removes:
        print('\n删除 %s' % p)


# ───────────────────────────── 执行与回滚 ─────────────────────────────

def probe(env, port, sni, path, timeout=6):
    """向本机 nginx 发一个 HTTPS 请求（SNI 和 Host 都是 sni）。返回 (状态码, 正文开头)；连不上时状态码是 None。"""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE
    data = b''
    try:
        with socket.create_connection((env.verify_host, port), timeout=timeout) as raw:
            with ctx.wrap_socket(raw, server_hostname=sni) as s:
                s.sendall(('GET %s HTTP/1.1\r\nHost: %s\r\nUser-Agent: relaylens-bind\r\nAccept: */*\r\nConnection: close\r\n\r\n' % (path, sni)).encode())
                while len(data) < 65536:
                    chunk = s.recv(8192)
                    if not chunk:
                        break
                    data += chunk
    except OSError as e:
        if not data:
            return None, str(e)
    head, _, body = data.partition(b'\r\n\r\n')
    m = re.match(rb'HTTP/1\.[01] (\d{3})', head)
    return (int(m.group(1)) if m else None), body[:400].decode('utf-8', 'replace')


def station_healthy(upstream):
    import urllib.request
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open('http://%s/healthz' % upstream, timeout=5) as r:
            return r.status == 200 and '"ok":true' in r.read(2000).decode('utf-8', 'replace')
    except OSError:
        return False


def is_ours(path):
    """只删 / 覆盖自己生成的文件：内容开头带着标记，或是指向这种文件的符号链接。"""
    try:
        target = os.path.realpath(path)
        with open(target, encoding='utf-8', errors='replace') as f:
            return MARK in f.read(300)
    except OSError:
        return False


def execute(env, plan, state_extra=None):
    """备份 → 改 → nginx -t → reload → 验证。任何一步不对就恢复原样。成功后返回备份目录。"""
    stamp = datetime.datetime.now().strftime('%Y%m%d-%H%M%S')
    backup = os.path.join(env.backup_dir, stamp + ('-undo' if plan.mode == 'undo' else ''))
    os.makedirs(backup, mode=0o700, exist_ok=True)
    saved = []  # [(路径, 备份文件 | None(原来不存在) | ('link', 目标))]

    def save(path):
        if os.path.islink(path):
            saved.append((path, ('link', os.readlink(path))))
        elif os.path.exists(path):
            copy = os.path.join(backup, path.strip('/').replace('/', '__'))
            shutil.copy2(path, copy)
            saved.append((path, copy))
        else:
            saved.append((path, None))

    def restore():
        for path, what in reversed(saved):
            if what is None or isinstance(what, tuple):
                if os.path.lexists(path):
                    os.remove(path)
                if isinstance(what, tuple):
                    os.symlink(what[1], path)
            elif os.path.exists(path) and not os.path.islink(path):
                write_keep_meta(path, read(what))
            else:
                shutil.copy2(what, path)

    for path, content in plan.creates:
        if os.path.lexists(path) and not is_ours(path):
            raise Fail('%s 已经存在，而且不是这个脚本生成的。为了不覆盖别人的文件，这里停下；请先把它挪走。' % path)

    before = [(p, probe(env, *p)[0]) for p in plan.unchanged]
    try:
        for path, new_text, _ in plan.edits:
            save(path)
            write_keep_meta(path, new_text)
        for path, content in plan.creates:
            save(path)
            if os.path.lexists(path):
                os.remove(path)
            os.makedirs(os.path.dirname(path), exist_ok=True)
            if isinstance(content, tuple):
                os.symlink(content[1], path)
            else:
                with open(path, 'w', encoding='utf-8') as f:
                    f.write(content)
                os.chmod(path, 0o644)
        for path in plan.removes:
            save(path)
            if os.path.lexists(path):
                os.remove(path)

        code, out = run(env.nginx_cmd + ['-t'])
        if code != 0:
            raise Fail('改完之后 nginx -t 没通过，已恢复原样（没有 reload，线上不受影响）。nginx 的输出：\n' + '\n'.join(out.strip().splitlines()[-12:]))
    except BaseException:
        restore()
        raise

    code, out = run(env.reload_cmd)
    problems = []
    if code != 0:
        problems.append('reload 失败：' + out.strip()[-400:])
    else:
        import time
        ok = plan.verify is None
        for _ in range(20):  # reload 后旧 worker 还会接一小会儿连接，等新配置接手
            time.sleep(0.5)
            if plan.verify is not None:
                status, body = probe(env, *plan.verify)
                ok = status == 200 and '"ok":true' in body
            if ok:
                break
        if not ok:
            problems.append('https://%s%s 没有返回检测站的健康检查（状态码 %s）。' % (plan.verify[1], plan.verify[2], status))
        for p, was in before:
            now = probe(env, *p)[0]
            if now != was:
                problems.append('https://%s%s 的状态码从 %s 变成了 %s。' % (p[1], p[2], was, now))
    if problems:
        restore()
        code2, out2 = run(env.nginx_cmd + ['-t'])
        if code2 == 0:
            run(env.reload_cmd)
        raise Fail('绑定后的验证没有通过，已恢复原样并重新加载：\n  - ' + '\n  - '.join(problems) + ('' if code2 == 0 else '\n注意：恢复后 nginx -t 仍然报错，请立即检查：\n' + out2[-600:]))

    if plan.mode == 'undo':
        if os.path.exists(env.state_file):
            os.replace(env.state_file, os.path.join(backup, 'state.json'))
    else:
        state = {
            'version': 1, 'mode': plan.mode, 'domain': plan.domain, 'path': plan.path, 'time': stamp, 'backup': backup,
            'edits': [{'file': f, 'ops': ops} for f, _, ops in plan.edits],
            'created': [p for p, _ in plan.creates],
        }
        state.update(state_extra or {})
        with open(env.state_file, 'w', encoding='utf-8') as f:
            json.dump(state, f, ensure_ascii=False, indent=1)
    return backup


def plan_undo(env):
    if not os.path.exists(env.state_file):
        raise Fail('没有找到绑定记录（%s），没有可以撤销的东西。' % env.state_file)
    with open(env.state_file, encoding='utf-8') as f:
        state = json.load(f)
    plan = Plan('undo', state['domain'], state.get('path'))
    for edit in state['edits']:
        f = edit['file']
        if not os.path.isfile(f):
            plan.notes.append('%s 已经不存在，跳过。' % f)
            continue
        lines = read(f).split('\n')
        for op in reversed(edit['ops']):
            want = op['new'] if op['kind'] == 'replace' else op['text']
            hits = [i for i, l in enumerate(lines) if l.strip() == want.strip()]
            if not hits:
                plan.notes.append('%s 里已经找不到当初改的那一行（%s），看来之后有人动过；这一处请手动核对。' % (f, want.strip()))
                continue
            i = min(hits, key=lambda x: abs(x - op['line']))
            if op['kind'] == 'replace':
                lines[i] = op['old']
            else:
                del lines[i]
        plan.edits.append((f, '\n'.join(lines), []))
    for p in state['created']:
        if os.path.lexists(p):
            if is_ours(p) or os.path.islink(p):
                plan.removes.append(p)
            else:
                plan.notes.append('%s 不像是这个脚本生成的，没有删。' % p)
    return plan, state


def main():
    ap = argparse.ArgumentParser(description='把检测站绑定到域名（改 nginx 配置）。', usage=__doc__)
    ap.add_argument('action', choices=['host', 'path', 'undo', 'plan'])
    ap.add_argument('args', nargs='*')
    ap.add_argument('--upstream', default=None, help='检测站地址，默认读 deploy/relay-lens.env 里的 HOST / PORT')
    ap.add_argument('--relay-url', default=None, help='host 模式：这个域名原来是中转站入口时，告诉旧客户端 API 搬到了哪里')
    ap.add_argument('--cert', default=None)
    ap.add_argument('--key', default=None)
    o = ap.parse_args()
    env = Env()

    dry = o.action == 'plan'
    action, args = (o.args[0], o.args[1:]) if dry and o.args else (o.action, o.args)
    if action not in ('host', 'path', 'undo'):
        raise Fail('plan 后面要跟 host、path 或 undo。')

    upstream = o.upstream
    if not upstream:
        conf = {}
        try:
            for line in read(os.path.join(HERE, 'relay-lens.env')).splitlines():
                m = re.match(r'^(HOST|PORT)=(.*)$', line.strip())
                if m:
                    conf[m.group(1)] = m.group(2).strip()
        except OSError:
            pass
        upstream = '%s:%s' % (conf.get('HOST', '127.0.0.1'), conf.get('PORT', '3210'))
    if not re.match(r'^[A-Za-z0-9.\-]+:\d{1,5}$', upstream):
        raise Fail('--upstream 的格式应当是 主机:端口，例如 127.0.0.1:3210。')
    for label, value, rx in (('--relay-url', o.relay_url, r'^https?://[A-Za-z0-9.\-]+(:\d{1,5})?(/[A-Za-z0-9._~/\-]*)?$'), ('--cert', o.cert, r'^/[A-Za-z0-9._/\-]+$'), ('--key', o.key, r'^/[A-Za-z0-9._/\-]+$')):
        if value and not re.match(rx, value):
            raise Fail('%s 的值里有不允许的字符。' % label)

    if not dry and os.geteuid() != 0 and 'RL_NGINX_DIR' not in os.environ:
        raise Fail('改 nginx 配置需要 root：在命令前面加 sudo。只想看看会改什么，用 plan。')

    if action == 'undo':
        plan, state = plan_undo(env)
        print('撤销 %s 的绑定（%s 模式，绑定于 %s）' % (state['domain'] + (state.get('path') or ''), state['mode'], state['time']))
    else:
        if not args or not DOMAIN_RE.match(args[0].lower()):
            raise Fail('请给出要绑定的域名，例如 www.example.com。')
        domain = args[0].lower()
        if not dry and os.path.exists(env.state_file):
            raise Fail('已经有一份绑定记录（%s）。要改绑，先执行 undo。' % env.state_file)
        if action == 'host':
            plan = plan_host(env, domain, upstream, o.relay_url, o.cert, o.key, strict=not dry)
        else:
            path = args[1] if len(args) > 1 else '/check'
            if not PATH_RE.match(path):
                raise Fail('子路径应当形如 /check：以 / 开头，只含小写字母、数字、- 和 _。')
            plan = plan_path(env, domain, path, upstream, strict=not dry)
    show_plan(plan)
    if dry:
        print('\n以上只是预览，什么都没有改。')
        return 0
    if action != 'undo' and not station_healthy(upstream):
        raise Fail('检测站（http://%s/healthz）没有响应。先把它跑起来：bash deploy/service.sh install' % upstream)

    backup = execute(env, plan)
    where = 'https://%s%s/' % (plan.domain, plan.path or '')
    if action == 'undo':
        print('\n已撤销，nginx 已重新加载。撤销前的文件备份在 %s' % backup)
    else:
        print('\n绑定完成，nginx 已重新加载：%s' % where)
        print('备份在 %s；撤销：sudo python3 -I %s undo' % (backup, os.path.join(HERE, 'bind_domain.py')))
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Fail as e:
        print('\n没有完成：%s' % e, file=sys.stderr)
        sys.exit(1)
