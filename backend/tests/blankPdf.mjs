// One blank page with real cross-reference offsets. Pad a blank content stream
// for size boundaries. Only the test client assembles the PDF in memory.
export function blankPdf(target) {
  function render(padding) {
    let pdf = '%PDF-1.4\n';
    const offsets = [];
    for (const obj of [
      '<< /Type /Catalog /Pages 2 0 R >>',
      '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources <<>> /Contents 4 0 R >>',
      '<< /Length ' + String(padding).padStart(10, '0') + ' >>\nstream\n' + ' '.repeat(padding) + '\nendstream',
    ]) {
      offsets.push(pdf.length);
      pdf += offsets.length + ' 0 obj\n' + obj + '\nendobj\n';
    }
    const start = pdf.length;
    pdf += 'xref\n0 5\n0000000000 65535 f \n';
    for (const offset of offsets) pdf += String(offset).padStart(10, '0') + ' 00000 n \n';
    return pdf + 'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + String(start).padStart(10, '0') + '\n%%EOF\n';
  }
  const base = render(0);
  return target ? render(target - base.length) : base;
}
