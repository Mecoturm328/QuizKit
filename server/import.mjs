import path from 'node:path';
import mammoth from 'mammoth';
import ExcelJS from 'exceljs';
import { parse } from 'csv-parse/sync';
import { PDFParse } from 'pdf-parse';
import { importSchema, bankFileSchema } from './questions.mjs';
import { parseQuestionText, docxHtmlText } from './text-import.mjs';
export const extensions = ['.json', '.csv', '.xlsx', '.txt', '.md', '.docx', '.pdf'];
export function uploadName(name) {
  // Multipart filenames can arrive as UTF-8 bytes decoded by Busboy as Latin-1.
  if (/^[\u0000-\u00ff]+$/.test(name)) {
    const decoded = Buffer.from(name, 'latin1').toString('utf8');
    if (!decoded.includes('\ufffd')) return decoded;
  }
  return name;
}
export async function extract(file) {
  file = {
    ...file,
    originalname: uploadName(file.originalname)
  };
  const ext = path.extname(file.originalname).toLowerCase();
  if (!extensions.includes(ext)) throw Object.assign(new Error('支持 PDF、DOCX、XLSX、CSV、TXT、Markdown、JSON；旧版 DOC/XLS 请另存为新版格式'), {
    status: 400
  });
  // A bank exported from QuizKit may carry the user's answer records.
  if (ext === '.json') return {
    structured: bankFileSchema.parse(JSON.parse(file.buffer.toString('utf8')))
  };
  if (file.size > 10 * 1024 * 1024) throw Object.assign(new Error('文件不能超过 10 MB（导出的题库 JSON 不超过 45 MB）'), {
    status: 413
  });
  if (ext === '.csv' || ext === '.xlsx') {
    let rows;
    if (ext === '.csv') rows = parse(file.buffer.toString('utf8'), {
      columns: true,
      skip_empty_lines: true,
      bom: true,
      trim: true
    }); else {
      const workbook = new ExcelJS.Workbook();
      await workbook.xlsx.load(file.buffer);
      const sheet = workbook.worksheets[0];
      if (!sheet) throw Object.assign(new Error('工作簿没有工作表'), {
        status: 400
      });
      const headers = sheet.getRow(1).values.slice(1).map(String);
      rows = [];
      sheet.eachRow((row, i) => {
        if (i > 1) rows.push(Object.fromEntries(headers.map((key, j) => [key, row.getCell(j + 1).text])));
      });
    }
    if (rows.length > 500) throw Object.assign(new Error('一次最多导入 500 道题'), {
      status: 400
    });
    if (rows.length && rows[0].type && rows[0].prompt) {
      const questions = rows.map(row => ({
        type: row.type,
        prompt: row.prompt,
        promptImages: JSON.parse(row.promptImages || '[]'),
        options: JSON.parse(row.options || '[]'),
        right: JSON.parse(row.right || '[]'),
        answer: JSON.parse(row.answer || 'null'),
        explanation: row.explanation || '',
        referenceImages: JSON.parse(row.referenceImages || '[]'),
        tag: row.tag || '未分类',
        difficulty: row.difficulty || '适中'
      }));
      return {
        structured: importSchema.parse({
          name: path.basename(file.originalname, ext),
          questions
        })
      };
    }
    return {
      text: JSON.stringify(rows)
    };
  }
  let text;
  const images = [];
  let imageBytes = 0;
  if (ext === '.docx') {
    const html = await mammoth.convertToHtml({
      buffer: file.buffer
    }, {
      convertImage: mammoth.images.imgElement(async image => {
        if (!['image/png', 'image/jpeg', 'image/webp'].includes(image.contentType)) throw Object.assign(new Error('Word 含有不支持的图片格式，请转换为 PNG、JPEG 或 WebP 后导入'), {
          status: 422
        });
        const src = 'data:' + image.contentType + ';base64,' + (await image.read('base64'));
        if (src.length > 1900000) throw Object.assign(new Error('Word 图片过大，请压缩至每张 1.4 MB 以内'), {
          status: 422
        });
        imageBytes += src.length;
        if (imageBytes > 45000000) throw Object.assign(new Error('Word 内嵌图片总量过大，请拆分文档后导入'), {
          status: 422
        });
        const index = images.push({
          src,
          alt: (image.altText || '文档图片 ' + (images.length + 1)).slice(0, 200)
        }) - 1;
        return {
          src: 'quizkit-image-' + index
        };
      })
    });
    if (html.messages.some(m => /unrecognised element.*(?:oMath|oMathPara)/i.test(m.message))) throw Object.assign(new Error('Word 包含原生公式，请先将公式转换为图片后导入，避免公式内容丢失'), {
      status: 422
    });
    text = docxHtmlText(html.value);
  } else if (ext === '.pdf') {
    const parser = new PDFParse({
      data: new Uint8Array(file.buffer)
    });
    try {
      text = (await parser.getText()).text;
    } finally {
      await parser.destroy();
    }
  } else text = file.buffer.toString('utf8');
  if (!text?.trim() || text.trim().length < 8) throw Object.assign(new Error('未提取到有效文字。扫描版 PDF 请先进行 OCR，再导入文字版文件。'), {
    status: 422
  });
  if (text.length > 80000) throw Object.assign(new Error('文档文字超过 8 万字符，请拆分后导入'), {
    status: 422
  });
  try {
    return {
      structured: parseQuestionText(text, {
        name: path.basename(file.originalname, ext),
        images
      }),
      method: 'rules'
    };
  } catch (error) {
    if (error.status !== 422) throw error;
    return {
      text,
      ruleError: error.message,
      ...(images.length ? {
        images,
        warning: '文档图片已保留。请保留 [图片:编号] 标记，修正题号、答案等格式后点击“按格式直接识别”；带图文档不使用文字 AI 整理。'
      } : {})
    };
  }
}
