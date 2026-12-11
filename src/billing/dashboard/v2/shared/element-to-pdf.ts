import jsPDF from 'jspdf';
import html2canvas from 'html2canvas';

/**
 * Rasterise an element and lay it into an A4 PDF, across as many pages as it takes.
 *
 * The pagination is the point. Every caller here used to do:
 *
 *     const imgHeight = (canvas.height * pageWidth) / canvas.width;
 *     pdf.addImage(imgData, 'PNG', 0, 0, pageWidth, imgHeight);
 *
 * which draws the whole document as one image at its full scaled height. jsPDF does not
 * flow that onto a second page — it clips at the page edge — so any document taller than
 * 297mm came out as its top portion and nothing else. An invoice a little over one page
 * long produced what looked like half a page.
 *
 * The fix is to add the same image once per page, each time shifted up by one page's
 * height, so each page shows its own slice of it.
 */
export async function elementToPdf(element: HTMLElement, scale = 2): Promise<jsPDF> {
  const canvas = await html2canvas(element, { scale, backgroundColor: '#ffffff' });
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4', compress: true });

  const pageWidth = pdf.internal.pageSize.getWidth();
  const pageHeight = pdf.internal.pageSize.getHeight();
  const imgData = canvas.toDataURL('image/png');
  // The height the canvas takes once scaled to the page's width.
  const imgHeight = (canvas.height * pageWidth) / canvas.width;

  pdf.addImage(imgData, 'PNG', 0, 0, pageWidth, imgHeight);

  // Each further page shows the next slice down. The tolerance stops a document that is
  // one page tall, or a rounding hair over it, from being given a blank second page.
  const TOLERANCE_MM = 1;
  let covered = pageHeight;
  while (covered < imgHeight - TOLERANCE_MM) {
    pdf.addPage();
    pdf.addImage(imgData, 'PNG', 0, -covered, pageWidth, imgHeight);
    covered += pageHeight;
  }

  return pdf;
}

/** The same, as a blob — which is what every caller here actually wants. */
export async function elementToPdfBlob(element: HTMLElement, scale = 2): Promise<Blob> {
  const pdf = await elementToPdf(element, scale);
  return pdf.output('blob');
}
