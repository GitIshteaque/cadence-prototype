import zlib from 'zlib';
import type { FollowUpRecord, JobApplication } from '../src/types/cadence.ts';

function safeExcelText(val: unknown, maxLen = 2000): string {
  const str = String(val ?? '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, maxLen);
  if (!str) return '';
  // Guard against spreadsheet formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(str)) {
    return `'${str}`;
  }
  return str;
}

function xmlEscape(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function colLetter(colIdx1Based: number): string {
  let n = colIdx1Based;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function inferPortalName(url: string): string {
  const u = (url || '').toLowerCase();
  if (!u) return 'Direct / Manual';
  if (u.includes('linkedin.com')) return 'LinkedIn';
  if (u.includes('naukri.com')) return 'Naukri';
  if (u.includes('shine.com')) return 'Shine.com';
  if (u.includes('apna.co')) return 'Apna';
  if (u.includes('internshala.com')) return 'Internshala';
  if (u.includes('indeed.com')) return 'Indeed';
  if (u.includes('glassdoor.com')) return 'Glassdoor';
  if (u.includes('wellfound.com')) return 'Wellfound';
  if (u.includes('google.com/maps')) return 'Kolkata Map';
  if (u.includes('greenhouse.io') || u.includes('lever.co') || u.includes('ashbyhq.com')) {
    return 'Company ATS';
  }
  return 'Company Website';
}

function computeFollowUpStatus(
  job: JobApplication,
  rec?: FollowUpRecord
): { needsFollowUp: string; dueNow: boolean } {
  if (['rejected', 'withdrawn', 'signed', 'offer'].includes(job.stage)) {
    return { needsFollowUp: 'No (Closed / Final)', dueNow: false };
  }
  if (['interview', 'screening'].includes(job.stage)) {
    return { needsFollowUp: 'Active Interview Stage', dueNow: false };
  }
  if (job.stage !== 'applied') {
    return { needsFollowUp: 'Not Applied Yet', dueNow: false };
  }
  if (rec?.responded) {
    return { needsFollowUp: 'No (Responded)', dueNow: false };
  }

  const today = new Date().toISOString().slice(0, 10);
  if (rec?.nextFollowUpDueAt) {
    if (today >= rec.nextFollowUpDueAt) {
      return { needsFollowUp: `YES — Follow-Up Due (${rec.nextFollowUpDueAt})`, dueNow: true };
    }
    return { needsFollowUp: `Scheduled (${rec.nextFollowUpDueAt})`, dueNow: false };
  }

  if (job.appliedDate) {
    const parsed = Date.parse(job.appliedDate);
    if (!Number.isNaN(parsed)) {
      const days = Math.floor((Date.now() - parsed) / (1000 * 60 * 60 * 24));
      if (days >= 3) {
        return { needsFollowUp: `YES — Applied ${days}d ago`, dueNow: true };
      }
      return { needsFollowUp: `Wait (${Math.max(1, 3 - days)}d left)`, dueNow: false };
    }
  }

  return { needsFollowUp: 'Pending Check-In', dueNow: false };
}

// =========================================================================
// MINIMAL ZERO-DEPENDENCY ZIP WRITER (CRC32 + DEFLATE) FOR VALID OOXML .XLSX
// =========================================================================
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function buildZipArchive(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const rawBuf = Buffer.from(entry.content, 'utf8');
    const deflated = zlib.deflateRawSync(rawBuf, { level: 6 });
    const checksum = crc32(rawBuf);

    // Local File Header (30 bytes + name)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // signature
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 flag
    localHeader.writeUInt16LE(8, 8); // compression method: deflate
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0, 12); // mod date
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(deflated.length, 18);
    localHeader.writeUInt32LE(rawBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // extra len

    localParts.push(localHeader, nameBuf, deflated);

    // Central Directory Header (46 bytes + name)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8 flag
    centralHeader.writeUInt16LE(8, 10); // deflate
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(deflated.length, 20);
    centralHeader.writeUInt32LE(rawBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // extra len
    centralHeader.writeUInt16LE(0, 32); // comment len
    centralHeader.writeUInt16LE(0, 34); // disk number
    centralHeader.writeUInt16LE(0, 36); // internal attrs
    centralHeader.writeUInt32LE(0, 38); // external attrs
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + deflated.length;
  }

  const centralDirBuf = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDirBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirBuf, eocd]);
}

// Style indices matching styles.xml below:
// 0 = normal default, 1 = Navy bold header, 2 = Normal wrap, 3 = Blue underlined link,
// 4 = Amber bold (Follow-Up Due), 5 = Green text (Applied/OK), 6 = Slate secondary header
function inlineStringCell(ref: string, value: string, styleIdx: number): string {
  const safe = xmlEscape(value);
  return `<c r="${ref}" t="inlineStr" s="${styleIdx}"><is><t xml:space="preserve">${safe}</t></is></c>`;
}

function numberCell(ref: string, value: number, styleIdx: number): string {
  return `<c r="${ref}" s="${styleIdx}"><v>${value}</v></c>`;
}

function buildStylesXml(): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <fonts count="5">
    <font><sz val="10"/><color rgb="FF18181B"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
    <font><u/><sz val="10"/><color rgb="FF1D4ED8"/><name val="Calibri"/></font>
    <font><b/><sz val="10"/><color rgb="FFB45309"/><name val="Calibri"/></font>
    <font><sz val="10"/><color rgb="FF15803D"/><name val="Calibri"/></font>
  </fonts>
  <fills count="5">
    <fill><patternFill patternType="none"/></fill>
    <fill><patternFill patternType="gray125"/></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF0F172A"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FFFFFBEB"/><bgColor indexed="64"/></patternFill></fill>
    <fill><patternFill patternType="solid"><fgColor rgb="FF334155"/><bgColor indexed="64"/></patternFill></fill>
  </fills>
  <borders count="2">
    <border><left/><right/><top/><bottom/><diagonal/></border>
    <border><left/><right/><top/><bottom style="thin"><color rgb="FFCBD5E1"/></bottom><diagonal/></border>
  </borders>
  <cellStyleXfs count="1">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0"/>
  </cellStyleXfs>
  <cellXfs count="7">
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
    <xf numFmtId="0" fontId="1" fillId="2" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" horizontal="left" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" horizontal="left" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="3" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="top" horizontal="left" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="4" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="top" horizontal="left" wrapText="1"/></xf>
    <xf numFmtId="0" fontId="1" fillId="4" borderId="1" xfId="0" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center" horizontal="left" wrapText="1"/></xf>
  </cellXfs>
</styleSheet>`;
}

export async function generateApplicationsExcelBuffer(params: {
  jobs: JobApplication[];
  followUpRecords?: Record<string, FollowUpRecord>;
  candidateName?: string;
}): Promise<Buffer> {
  const followUps = params.followUpRecords || {};
  const sortedJobs = [...params.jobs].sort((a, b) => (b.fitScore ?? -1) - (a.fitScore ?? -1));

  // =========================================================================
  // SHEET 1: PRIMARY APPLICATIONS, CONTACTS, CLICKABLE LINKS & FOLLOW-UPS
  // =========================================================================
  const s1Columns = [
    { header: 'Match %', width: 11 },
    { header: 'Company', width: 26 },
    { header: 'Job Title', width: 32 },
    { header: 'Stage', width: 15 },
    { header: 'Needs Follow-Up?', width: 26 },
    { header: 'Source Portal', width: 16 },
    { header: 'Job Portal Link', width: 40 },
    { header: 'Company HR Email', width: 28 },
    { header: 'Company Phone', width: 18 },
    { header: 'Contact Name', width: 20 },
    { header: 'Location', width: 26 },
    { header: 'Work Mode', width: 12 },
    { header: 'Compensation', width: 18 },
    { header: 'Applied Date', width: 14 },
    { header: 'Follow-Ups Sent', width: 15 },
    { header: 'Last Email Follow-Up', width: 19 },
    { header: 'Last Call Follow-Up', width: 19 },
    { header: 'Next Follow-Up Due', width: 18 },
    { header: 'CV & Cover Letter', width: 18 },
    { header: 'ATS Score', width: 12 },
    { header: 'Notes & Call Logs', width: 36 },
    { header: 'Interview Prep (Secondary)', width: 24 },
  ];

  const s1ColsXml = s1Columns
    .map((c, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${c.width}" customWidth="1"/>`)
    .join('');

  const s1RowsXml: string[] = [];
  const s1Hyperlinks: Array<{ ref: string; rId: string; url: string }> = [];

  // Header row 1
  const headerCells1 = s1Columns
    .map((c, idx) => inlineStringCell(`${colLetter(idx + 1)}1`, c.header, 1))
    .join('');
  s1RowsXml.push(`<row r="1" ht="24" customHeight="1">${headerCells1}</row>`);

  sortedJobs.forEach((job, i) => {
    const r = i + 2;
    const rec = followUps[job.id];
    const fu = computeFollowUpStatus(job, rec);
    const portalName = inferPortalName(job.sourceUrl);
    const cleanUrl = /^https?:\/\//i.test(job.sourceUrl || '') ? job.sourceUrl.trim() : '';
    const combinedNotes = [job.notes, rec?.callNotes ? `Call Notes: ${rec.callNotes}` : '']
      .filter(Boolean)
      .join(' | ');

    let linkCellXml: string;
    if (cleanUrl) {
      const rId = `rId${s1Hyperlinks.length + 1}`;
      s1Hyperlinks.push({ ref: `G${r}`, rId, url: cleanUrl });
      linkCellXml = inlineStringCell(`G${r}`, cleanUrl, 3);
    } else {
      linkCellXml = inlineStringCell(`G${r}`, '—', 2);
    }

    const fuStyle = fu.dueNow ? 4 : job.stage === 'applied' ? 5 : 2;
    const prepLabel = job.interviewPrep
      ? `Ready (${job.interviewPrep.questions?.length || 0} Qs)`
      : 'Not Generated';

    const cells = [
      inlineStringCell(`A${r}`, job.fitScore >= 0 ? `${job.fitScore}%` : 'Pending', 2),
      inlineStringCell(`B${r}`, safeExcelText(job.company, 180), 2),
      inlineStringCell(`C${r}`, safeExcelText(job.title, 240), 2),
      inlineStringCell(`D${r}`, safeExcelText(job.stage.toUpperCase(), 30), 2),
      inlineStringCell(`E${r}`, safeExcelText(fu.needsFollowUp, 80), fuStyle),
      inlineStringCell(`F${r}`, safeExcelText(portalName, 40), 2),
      linkCellXml,
      inlineStringCell(`H${r}`, safeExcelText(job.contactEmail || '', 254), 2),
      inlineStringCell(`I${r}`, safeExcelText(job.contactPhone || '', 64), 2),
      inlineStringCell(`J${r}`, safeExcelText(job.contactName || '', 120), 2),
      inlineStringCell(`K${r}`, safeExcelText(job.location, 180), 2),
      inlineStringCell(`L${r}`, safeExcelText(job.workMode, 30), 2),
      inlineStringCell(`M${r}`, safeExcelText(job.compensation, 160), 2),
      inlineStringCell(`N${r}`, safeExcelText(job.appliedDate || '', 40), 2),
      numberCell(`O${r}`, rec?.followUpCount ?? 0, 2),
      inlineStringCell(`P${r}`, safeExcelText(rec?.lastEmailFollowUpAt || '', 40), 2),
      inlineStringCell(`Q${r}`, safeExcelText(rec?.lastCallFollowUpAt || '', 40), 2),
      inlineStringCell(`R${r}`, safeExcelText(rec?.nextFollowUpDueAt || '', 40), 2),
      inlineStringCell(`S${r}`, job.tailoredPackage ? 'Tailored Ready' : 'Not Drafted', 2),
      inlineStringCell(`T${r}`, job.reviewAudit ? `${job.reviewAudit.atsScore}%` : '—', 2),
      inlineStringCell(`U${r}`, safeExcelText(combinedNotes, 1200), 2),
      inlineStringCell(`V${r}`, prepLabel, 2),
    ].join('');

    s1RowsXml.push(`<row r="${r}">${cells}</row>`);
  });

  const lastRow1 = Math.max(1, sortedJobs.length + 1);
  const hyperlinksXml =
    s1Hyperlinks.length > 0
      ? `<hyperlinks>${s1Hyperlinks
          .map((h) => `<hyperlink ref="${h.ref}" r:id="${h.rId}"/>`)
          .join('')}</hyperlinks>`
      : '';

  const sheet1Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>${s1ColsXml}</cols>
  <sheetData>${s1RowsXml.join('')}</sheetData>
  <autoFilter ref="A1:V${lastRow1}"/>
  ${hyperlinksXml}
</worksheet>`;

  const sheet1RelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${s1Hyperlinks
    .map(
      (h) =>
        `<Relationship Id="${h.rId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${xmlEscape(h.url)}" TargetMode="External"/>`
    )
    .join('')}
</Relationships>`;

  // =========================================================================
  // SHEET 2: INTERVIEW PREP (SECONDARY REFERENCE SHEET)
  // =========================================================================
  const s2Columns = [
    { header: 'Company', width: 24 },
    { header: 'Job Title', width: 28 },
    { header: 'Stage', width: 14 },
    { header: 'Company Briefing', width: 45 },
    { header: 'Top Questions to Expect', width: 55 },
    { header: 'Smart Questions to Ask', width: 45 },
  ];
  const s2ColsXml = s2Columns
    .map((c, idx) => `<col min="${idx + 1}" max="${idx + 1}" width="${c.width}" customWidth="1"/>`)
    .join('');
  const s2RowsXml: string[] = [
    `<row r="1" ht="22" customHeight="1">${s2Columns
      .map((c, idx) => inlineStringCell(`${colLetter(idx + 1)}1`, c.header, 6))
      .join('')}</row>`,
  ];

  const prepJobs = sortedJobs.filter((j) => Boolean(j.interviewPrep));
  prepJobs.forEach((job, i) => {
    const r = i + 2;
    const prep = job.interviewPrep!;
    const questionsText = (prep.questions || [])
      .slice(0, 6)
      .map((q, idx) => `${idx + 1}. ${q.question}`)
      .join('\n');
    const askText = (prep.questionsToAsk || []).slice(0, 6).join('\n');

    const cells = [
      inlineStringCell(`A${r}`, safeExcelText(job.company, 180), 2),
      inlineStringCell(`B${r}`, safeExcelText(job.title, 240), 2),
      inlineStringCell(`C${r}`, safeExcelText(job.stage.toUpperCase(), 30), 2),
      inlineStringCell(`D${r}`, safeExcelText(prep.companyBrief || '', 1500), 2),
      inlineStringCell(`E${r}`, safeExcelText(questionsText, 2000), 2),
      inlineStringCell(`F${r}`, safeExcelText(askText, 1500), 2),
    ].join('');
    s2RowsXml.push(`<row r="${r}">${cells}</row>`);
  });

  const sheet2Xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
  <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
  <sheetFormatPr defaultRowHeight="18"/>
  <cols>${s2ColsXml}</cols>
  <sheetData>${s2RowsXml.join('')}</sheetData>
</worksheet>`;

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
  <Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
</Types>`;

  const rootRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`;

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>
    <sheet name="Applications &amp; Follow-Ups" sheetId="1" r:id="rId1"/>
    <sheet name="Interview Prep (Secondary)" sheetId="2" r:id="rId2"/>
  </sheets>
</workbook>`;

  const workbookRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
  <Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
  <Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`;

  const entries = [
    { name: '[Content_Types].xml', content: contentTypesXml },
    { name: '_rels/.rels', content: rootRelsXml },
    { name: 'xl/workbook.xml', content: workbookXml },
    { name: 'xl/_rels/workbook.xml.rels', content: workbookRelsXml },
    { name: 'xl/styles.xml', content: buildStylesXml() },
    { name: 'xl/worksheets/sheet1.xml', content: sheet1Xml },
    { name: 'xl/worksheets/sheet2.xml', content: sheet2Xml },
  ];

  if (s1Hyperlinks.length > 0) {
    entries.push({ name: 'xl/worksheets/_rels/sheet1.xml.rels', content: sheet1RelsXml });
  }

  return buildZipArchive(entries);
}
