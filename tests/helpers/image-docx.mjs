import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
const require = createRequire(import.meta.resolve('exceljs'));
const JSZip = require('jszip');
const escape = text => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const text = value => `<w:r><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
const image = id => `<w:r><w:drawing><wp:inline><wp:extent cx="4953000" cy="2667000"/><wp:docPr id="${id}" name="triangle-${id}" descr="直角三角形 ${id}"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:blipFill><a:blip r:embed="rId${id}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
const p = value => `<w:p>${value}</w:p>`;
export async function imageDocx({
  malformed = false,
  nativeMath = false
} = {}) {
  const zip = new JSZip(),
    png = await readFile(new URL('../fixtures/math-triangle.png', import.meta.url));
  const paragraphs = [p(text('1.【单选题】已知下图中两条直角边分别为 3、4。') + image(1) + text('求三角形的面积。')), p(text('A.6')), p(text('B.12')), p(text(malformed ? '答案缺少冒号 A' : '答案:A')), p(text('解析:面积为 3×4÷2=6。') + image(2)), p(text('2.【填空题】根据图形') + image(3) + text('，斜边长为____。')), p(text('答案:5')), p(text('3.【简答题】')), p(image(4)), p(text('答案:利用勾股定理可得斜边长为5。'))];
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><w:body>${paragraphs.join('')}</w:body></w:document>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${[1, 2, 3, 4].map(id => `<Relationship Id="rId${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/image${id}.png"/>`).join('')}</Relationships>`);
  for (const id of [1, 2, 3, 4]) zip.file(`word/media/image${id}.png`, png);
  if (nativeMath) {
    const doc = await zip.file('word/document.xml').async('string');
    zip.file('word/document.xml', doc.replace('<w:body>', '<w:body><w:p><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x+y</m:t></m:r></m:oMath></w:p>'));
  }
  return zip.generateAsync({
    type: 'nodebuffer'
  });
}
