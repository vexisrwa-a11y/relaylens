// 最小可用 PDF 生成器：若干页，每页若干行 Helvetica 文本（标准 14 字体，无需内嵌）。
// 用于"文档输入"探针 —— 把随机验证码写进 PDF 的不同页，检查中转站是否真的
// 把 PDF 透传给了支持文档输入的模型。

function escapePdfText(s) {
  return String(s).replace(/[\\()]/g, (m) => '\\' + m);
}

/**
 * @param {Array<Array<{text: string, size?: number}>>} pages 每页是一组文本行
 * @returns {Buffer}
 */
export function encodePDF(pages) {
  if (!pages.length) throw new Error('encodePDF: 至少需要一页');
  const objects = []; // 下标 i 对应对象号 i+1
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };

  const catalogId = add(null);
  const pagesId = add(null);
  const fontId = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');

  const pageIds = [];
  for (const lines of pages) {
    let y = 760;
    const ops = ['BT'];
    for (const line of lines) {
      const size = line.size ?? 24;
      y -= size + 18;
      ops.push(`/F1 ${size} Tf`, `1 0 0 1 72 ${y} Tm`, `(${escapePdfText(line.text)}) Tj`);
    }
    ops.push('ET');
    const stream = ops.join('\n');
    const contentId = add(`<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`);
    const pageId = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Contents ${contentId} 0 R ` +
        `/Resources << /Font << /F1 ${fontId} 0 R >> >> >>`,
    );
    pageIds.push(pageId);
  }
  objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
  objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

  let out = '%PDF-1.4\n%\xE2\xE3\xCF\xD3\n';
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xrefAt = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n`;
  out += '0000000000 65535 f \n';
  for (const off of offsets) out += `${String(off).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
