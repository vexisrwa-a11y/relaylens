#!/usr/bin/python3 -I
# -*- coding: utf-8 -*-
"""bind_domain.py 里 nginx 配置解析器的自测：python3 -I deploy/test_parser.py"""
import importlib.util
import os
import sys

sys.dont_write_bytecode = True  # 不在 deploy/ 下留 __pycache__

spec = importlib.util.spec_from_file_location('bind_domain', os.path.join(os.path.dirname(os.path.realpath(__file__)), 'bind_domain.py'))
bd = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bd)

CONF = r'''
# server { listen 443 ssl; server_name commented.example; }   注释里的块不算
user www-data;
http {
    map $http_upgrade $connection_upgrade { default upgrade; '' close; }
    map $uri $x { "~^/a{2}/(?<n>\d+);$" "v;{}#"; default ${uri}_x; }
    upstream backend { server 127.0.0.1:3040; server unix:/run/x.sock; }
    log_format main '$remote_addr "$request" # not a comment';

    server {
        listen 80;
        server_name a.example www.a.example;
        location / { return 301 https://$host$request_uri; }
    }
    server {
        listen 443 ssl http2;
        listen [::]:443 ssl http2;
        server_name a.example
                    www.a.example;          # 多行写法
        ssl_certificate     /etc/ssl/a.pem;
        ssl_certificate_key	/etc/ssl/a.key;
        include /etc/letsencrypt/options-ssl-nginx.conf;
        if ($request ~* "^[A-Z]+ [a-z]+://") { return 400; }
        location /.well-known/acme-challenge/ {
            root /var/www/html;
        }
        location ~ "^/v(\d{1,2})/" { proxy_pass http://backend; proxy_set_header X-Id ${request_id}; }
        location = /x { return 200 'a;b{c}d'; }
        location / {
            location ~ \.php$ { return 403; }
            proxy_pass http://backend;
        }
    }
    server {
        listen 127.0.0.1:8443 ssl;
        server_name *.b.example .c.example "quoted.example";
        ssl_certificate /etc/ssl/b.pem; ssl_certificate_key /etc/ssl/b.key;
    }
    server { listen unix:/run/y.sock; server_name sock.example; }
    server { listen 8080; server_name plain.example; }
}
'''

servers = bd.parse_servers(CONF)
checks = []
def eq(label, got, want):
    checks.append((label, got == want, got, want))

eq('server 块数量（注释和 upstream 里的 server 不算）', len(servers), 5)
s80, s443, sb, sock, plain = servers
eq('80 块的域名', bd.all_names(s80), ['a.example', 'www.a.example'])
eq('80 块不是 HTTPS', bd.is_https(s80), False)
eq('443 块是 HTTPS', bd.is_https(s443), True)
eq('多行 server_name 的域名', bd.all_names(s443), ['a.example', 'www.a.example'])
eq('多行 server_name 的起止行不同', s443['names'][0][1] != s443['names'][0][2], True)
eq('443 块的 listen', [a for a, _ in s443['listens']], [['443', 'ssl', 'http2'], ['[::]:443', 'ssl', 'http2']])
eq('443 块的 ssl 相关行数（证书、私钥、include）', len(s443['ssl']), 3)
eq('server 级 location（嵌套的不算）', [t[-1] for t, _, _ in s443['locations']], ['/.well-known/acme-challenge/', r'^/v(\d{1,2})/', '/x', '/'])
lines = CONF.split('\n')
first, last = [(f, l) for t, f, l in s443['locations'] if t[-1].startswith('/.well-known/')][0]
eq('多行 location 的起止行', (lines[first].strip(), lines[last].strip()), ('location /.well-known/acme-challenge/ {', '}'))
eq('端口：443', bd.https_port(s443), 443)
eq('端口：127.0.0.1:8443', bd.https_port(sb), 8443)
eq('通配与引号域名', bd.all_names(sb), ['*.b.example', '.c.example', 'quoted.example'])
eq('同一行两条 ssl 指令', len(sb['ssl']), 2)
eq('unix 套接字没有端口', bd.listen_port(['unix:/run/y.sock']), None)
eq('unix 套接字不算 HTTPS', bd.is_https(sock), False)
eq('8080 不算 HTTPS', bd.is_https(plain), False)
for domain, want in [('www.a.example', 'exact'), ('x.b.example', 'wildcard'), ('b.example', None), ('c.example', 'wildcard'), ('y.c.example', 'wildcard'), ('zc.example', None), ('other.example', None)]:
    hit = [bd.serves(s, domain) for s in servers if bd.serves(s, domain) and bd.is_https(s)]
    eq('匹配 %s' % domain, hit[0] if hit else None, want)
toks = [t for k, t, _, _ in bd.statements("a 'x;y' \"p{q}\" ${v}w z\;k; b {} # c { d;\ne;")]
eq('引号、${}、转义、注释', toks, [['a', 'x;y', 'p{q}', '${v}w', 'z\\;k'], ['b'], [], ['e']])
eq('引号里的转义', [t for k, t, _, _ in bd.statements(r'''a "q\"q" 'it\'s' "\d\.\\" "t\tb";''')], [['a', 'q"q', "it's", '\\d\\.\\', 't\tb']])
eq('listen 端口的各种写法', [bd.listen_port(a) for a in (['80'], ['8443', 'ssl'], ['[::]:443'], ['0.0.0.0:444'], ['localhost:8000'], ['[::1]'], ['example.com'])], [80, 8443, 443, 444, 8000, 80, 80])

failed = [c for c in checks if not c[1]]
for label, ok, got, want in checks:
    if not ok:
        print('✖ %s\n    实际 %r\n    期望 %r' % (label, got, want))
print('解析器自测：通过 %d 项，失败 %d 项' % (len(checks) - len(failed), len(failed)))
sys.exit(1 if failed else 0)
