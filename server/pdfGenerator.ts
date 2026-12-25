import PDFDocument from 'pdfkit';
import type { TailoredPackage } from '../src/types/cadence.ts';

export type PdfExportKind = 'cv' | 'coverLetter' | 'both';

function cleanLine(val: string | undefined | null, maxLen = 4000): string {
  return String(val || '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function drawSectionHeading(doc: PDFKit.PDFDocument, title: string) {
  const leftX = doc.page.margins.left;
  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

  if (doc.y > doc.page.height - 95) {
    doc.addPage();
  }

  doc.x = leftX;
  doc.moveDown(0.5);
  doc
    .font('Helvetica-Bold')
    .fontSize(9.5)
    .fillColor('#0F172A')
    .text(title.toUpperCase(), leftX, doc.y, {
      width: pageWidth,
      characterSpacing: 0.9,
      align: 'left',
    });

  const ruleY = doc.y + 2;
  doc
    .moveTo(leftX, ruleY)
    .lineTo(leftX + pageWidth, ruleY)
    .lineWidth(0.75)
    .strokeColor('#CBD5E1')
    .stroke();

  doc.x = leftX;
  doc.y = ruleY + 6;
}

/**
 * Renders a two-column header row (bold left title + muted right-aligned date)
 * and ALWAYS resets doc.x back to leftX and advances doc.y cleanly below both columns.
 */
function drawLeftRightRow(
  doc: PDFKit.PDFDocument,
  params: {
    leftText: string;
    rightText?: string;
    leftFontSize?: number;
    rightWidth?: number;
  }
) {
  const leftX = doc.page.margins.left;
  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;
  const rightWidth = params.rightText ? params.rightWidth ?? 115 : 0;
  const leftWidth = params.rightText ? pageWidth - rightWidth - 10 : pageWidth;
  const rowY = doc.y;

  doc
    .font('Helvetica-Bold')
    .fontSize(params.leftFontSize ?? 10.2)
    .fillColor('#0F172A')
    .text(params.leftText, leftX, rowY, {
      width: leftWidth,
      align: 'left',
      lineGap: 1.5,
    });
  const afterLeftY = doc.y;

  let afterRightY = rowY;
  if (params.rightText) {
    doc
      .font('Helvetica')
      .fontSize(8.8)
      .fillColor('#475569')
      .text(params.rightText, leftX + pageWidth - rightWidth, rowY + 1, {
        width: rightWidth,
        align: 'right',
      });
    afterRightY = doc.y;
  }

  // Strictly reset cursor to full-width left margin
  doc.x = leftX;
  doc.y = Math.max(afterLeftY, afterRightY);
}

function renderCvSection(doc: PDFKit.PDFDocument, pkg: TailoredPackage) {
  const { cv } = pkg;
  const leftX = doc.page.margins.left;
  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

  doc.x = leftX;

  // Executive Header
  doc
    .font('Helvetica-Bold')
    .fontSize(20)
    .fillColor('#0F172A')
    .text(cleanLine(cv.fullName, 160) || 'Candidate Name', leftX, doc.y, {
      width: pageWidth,
      align: 'left',
    });

  if (cv.headline) {
    doc.x = leftX;
    doc
      .moveDown(0.15)
      .font('Helvetica')
      .fontSize(10.8)
      .fillColor('#334155')
      .text(cleanLine(cv.headline, 240), leftX, doc.y, {
        width: pageWidth,
        align: 'left',
      });
  }

  if (cv.contactLine) {
    doc.x = leftX;
    doc
      .moveDown(0.18)
      .font('Helvetica')
      .fontSize(8.8)
      .fillColor('#475569')
      .text(cleanLine(cv.contactLine, 320), leftX, doc.y, {
        width: pageWidth,
        align: 'left',
      });
  }

  const headerRuleY = doc.y + 6;
  doc
    .moveTo(leftX, headerRuleY)
    .lineTo(leftX + pageWidth, headerRuleY)
    .lineWidth(1.25)
    .strokeColor('#0F172A')
    .stroke();
  doc.x = leftX;
  doc.y = headerRuleY + 6;

  // Summary
  if (cv.summary) {
    drawSectionHeading(doc, 'Profile Summary');
    doc
      .font('Helvetica')
      .fontSize(9.6)
      .fillColor('#1E293B')
      .text(cleanLine(cv.summary, 3000), leftX, doc.y, {
        width: pageWidth,
        lineGap: 2.3,
        align: 'left',
      });
    doc.x = leftX;
  }

  // Core Skills
  if (Array.isArray(cv.skills) && cv.skills.length > 0) {
    drawSectionHeading(doc, 'Core Competencies');
    const skillsText = cv.skills
      .map((s) => cleanLine(s, 100))
      .filter(Boolean)
      .join('  •  ');
    doc
      .font('Helvetica')
      .fontSize(9.4)
      .fillColor('#1E293B')
      .text(skillsText, leftX, doc.y, {
        width: pageWidth,
        lineGap: 2.3,
        align: 'left',
      });
    doc.x = leftX;
  }

  // Experience
  if (Array.isArray(cv.experiences) && cv.experiences.length > 0) {
    drawSectionHeading(doc, 'Experience');
    for (let idx = 0; idx < cv.experiences.length; idx++) {
      const exp = cv.experiences[idx];
      if (doc.y > doc.page.height - 105) {
        doc.addPage();
        doc.x = leftX;
      }

      const roleTitle = [cleanLine(exp.role, 160), cleanLine(exp.company, 160)]
        .filter(Boolean)
        .join(' — ');
      const datesText = cleanLine(exp.dates, 80);

      drawLeftRightRow(doc, {
        leftText: roleTitle,
        rightText: datesText,
        leftFontSize: 10.2,
        rightWidth: 118,
      });

      if (exp.location) {
        doc
          .font('Helvetica')
          .fontSize(8.8)
          .fillColor('#64748B')
          .text(cleanLine(exp.location, 120), leftX, doc.y + 1, {
            width: pageWidth,
            align: 'left',
          });
        doc.x = leftX;
      }

      doc.y += 3;

      const bullets = Array.isArray(exp.bullets)
        ? exp.bullets.map((b) => cleanLine(b, 700)).filter(Boolean)
        : [];
      for (const bullet of bullets) {
        if (doc.y > doc.page.height - 58) {
          doc.addPage();
          doc.x = leftX;
        }
        const bulletY = doc.y;
        doc
          .font('Helvetica-Bold')
          .fontSize(9.4)
          .fillColor('#334155')
          .text('•', leftX + 4, bulletY, { width: 10, align: 'left' });
        doc
          .font('Helvetica')
          .fontSize(9.4)
          .fillColor('#1E293B')
          .text(bullet, leftX + 14, bulletY, {
            width: pageWidth - 14,
            lineGap: 1.9,
            align: 'left',
          });
        doc.x = leftX;
        doc.y += 2;
      }

      if (idx < cv.experiences.length - 1) {
        doc.y += 5;
      }
    }
  }

  // Projects
  if (Array.isArray(cv.projects) && cv.projects.length > 0) {
    drawSectionHeading(doc, 'Selected Projects');
    for (let idx = 0; idx < cv.projects.length; idx++) {
      const proj = cv.projects[idx];
      if (doc.y > doc.page.height - 85) {
        doc.addPage();
        doc.x = leftX;
      }
      const projTitle = [cleanLine(proj.name, 160), cleanLine(proj.context, 160)]
        .filter(Boolean)
        .join(' · ');

      drawLeftRightRow(doc, {
        leftText: projTitle,
        rightText: cleanLine(proj.dates, 60),
        leftFontSize: 9.8,
        rightWidth: 95,
      });

      if (proj.summary) {
        doc
          .font('Helvetica')
          .fontSize(9.3)
          .fillColor('#1E293B')
          .text(cleanLine(proj.summary, 1200), leftX, doc.y + 2, {
            width: pageWidth,
            lineGap: 2,
            align: 'left',
          });
        doc.x = leftX;
      }

      if (idx < cv.projects.length - 1) {
        doc.y += 6;
      }
    }
  }

  // Education
  if (Array.isArray(cv.education) && cv.education.length > 0) {
    drawSectionHeading(doc, 'Education');
    for (let idx = 0; idx < cv.education.length; idx++) {
      const edu = cv.education[idx];
      if (doc.y > doc.page.height - 68) {
        doc.addPage();
        doc.x = leftX;
      }
      const eduTitle = [cleanLine(edu.degree, 180), cleanLine(edu.institution, 180)]
        .filter(Boolean)
        .join(' — ');

      drawLeftRightRow(doc, {
        leftText: eduTitle,
        rightText: cleanLine(edu.dates, 60),
        leftFontSize: 9.8,
        rightWidth: 95,
      });

      if (edu.details) {
        doc
          .font('Helvetica')
          .fontSize(9.1)
          .fillColor('#475569')
          .text(cleanLine(edu.details, 600), leftX, doc.y + 1, {
            width: pageWidth,
            align: 'left',
          });
        doc.x = leftX;
      }

      if (idx < cv.education.length - 1) {
        doc.y += 5;
      }
    }
  }
}

function renderCoverLetterSection(
  doc: PDFKit.PDFDocument,
  pkg: TailoredPackage,
  jobTitle: string,
  company: string
) {
  const { cv, coverLetter } = pkg;
  const leftX = doc.page.margins.left;
  const pageWidth = doc.page.width - doc.page.margins.left - doc.page.margins.right;

  doc.x = leftX;

  // Matching Letterhead
  doc
    .font('Helvetica-Bold')
    .fontSize(19)
    .fillColor('#0F172A')
    .text(cleanLine(cv.fullName, 160) || 'Candidate Name', leftX, doc.y, {
      width: pageWidth,
      align: 'left',
    });

  if (cv.contactLine) {
    doc.x = leftX;
    doc
      .moveDown(0.2)
      .font('Helvetica')
      .fontSize(8.8)
      .fillColor('#475569')
      .text(cleanLine(cv.contactLine, 320), leftX, doc.y, {
        width: pageWidth,
        align: 'left',
      });
  }

  const ruleY = doc.y + 6;
  doc
    .moveTo(leftX, ruleY)
    .lineTo(leftX + pageWidth, ruleY)
    .lineWidth(1.2)
    .strokeColor('#0F172A')
    .stroke();
  doc.x = leftX;
  doc.y = ruleY + 18;

  // Meta block
  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor('#475569')
    .text(cleanLine(coverLetter.date, 80) || new Date().toLocaleDateString('en-US'), leftX, doc.y, {
      width: pageWidth,
      align: 'left',
    });
  doc.y += 4;
  doc
    .font('Helvetica-Bold')
    .fontSize(10.2)
    .fillColor('#0F172A')
    .text(cleanLine(coverLetter.recipientLine, 200) || `Hiring Team · ${cleanLine(company, 160)}`, leftX, doc.y, {
      width: pageWidth,
      align: 'left',
    });
  doc
    .font('Helvetica')
    .fontSize(9.5)
    .fillColor('#475569')
    .text(`Re: ${cleanLine(jobTitle, 200)}`, leftX, doc.y + 1, {
      width: pageWidth,
      align: 'left',
    });

  doc.y += 16;

  // Salutation
  doc
    .font('Helvetica-Bold')
    .fontSize(10.2)
    .fillColor('#0F172A')
    .text(cleanLine(coverLetter.salutation, 160) || 'Dear Hiring Team,', leftX, doc.y, {
      width: pageWidth,
      align: 'left',
    });
  doc.y += 10;

  // Body paragraphs
  const paragraphs = [
    cleanLine(coverLetter.opening, 2000),
    ...(Array.isArray(coverLetter.bodyParagraphs)
      ? coverLetter.bodyParagraphs.map((p) => cleanLine(p, 2500))
      : []),
    cleanLine(coverLetter.closing, 2000),
  ].filter(Boolean);

  for (const para of paragraphs) {
    if (doc.y > doc.page.height - 90) {
      doc.addPage();
      doc.x = leftX;
    }
    doc
      .font('Helvetica')
      .fontSize(10.1)
      .fillColor('#1E293B')
      .text(para, leftX, doc.y, {
        width: pageWidth,
        lineGap: 3.1,
        align: 'left',
      });
    doc.x = leftX;
    doc.y += 10;
  }

  doc.y += 6;
  doc
    .font('Helvetica')
    .fontSize(10.1)
    .fillColor('#1E293B')
    .text(cleanLine(coverLetter.signOff, 100) || 'Sincerely,', leftX, doc.y, {
      width: pageWidth,
      align: 'left',
    });
  doc.y += 5;
  doc
    .font('Helvetica-Bold')
    .fontSize(10.8)
    .fillColor('#0F172A')
    .text(cleanLine(cv.fullName, 160) || 'Candidate Name', leftX, doc.y, {
      width: pageWidth,
      align: 'left',
    });
}

export function sanitizePdfFilename(parts: string[]): string {
  const joined = parts
    .map((p) =>
      String(p || '')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 48)
    )
    .filter(Boolean)
    .join('_');
  return `${joined || 'Application_Document'}.pdf`;
}

export async function generatePackagePdfBuffer(params: {
  tailoredPackage: TailoredPackage;
  kind: PdfExportKind;
  jobTitle: string;
  company: string;
}): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 40, bottom: 40, left: 46, right: 46 },
      info: {
        Title: `${cleanLine(params.tailoredPackage.cv?.fullName, 120)} - ${cleanLine(params.jobTitle, 120)}`,
        Author: cleanLine(params.tailoredPackage.cv?.fullName, 120) || 'A&I Career Consultancy',
        Creator: 'A&I Career Consultancy',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', (err) => reject(err));

    if (params.kind === 'cv') {
      renderCvSection(doc, params.tailoredPackage);
    } else if (params.kind === 'coverLetter') {
      renderCoverLetterSection(doc, params.tailoredPackage, params.jobTitle, params.company);
    } else {
      renderCvSection(doc, params.tailoredPackage);
      doc.addPage();
      renderCoverLetterSection(doc, params.tailoredPackage, params.jobTitle, params.company);
    }

    doc.end();
  });
}
