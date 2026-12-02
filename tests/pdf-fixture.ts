export const pdfTitle = "Deterministic Reading Fixture";
export const firstPage = "The clockmaker found a silver key under the old oak tree.";
export const secondPage = "A violet lighthouse guarded the shoreline before sunrise.";
export const thirdPage = "The travelers opened the map and prepared for their expedition.";

export function makePdf(): Buffer {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  add("<< /Type /Catalog /Pages 2 0 R /Outlines 10 0 R >>");
  add("<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>");
  add("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>");

  for (const [index, text] of [firstPage, secondPage, thirdPage].entries()) {
    const contentId = 5 + index * 2;
    add("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 460 650] " +
      "/Resources << /Font << /F1 3 0 R >> >> /Contents " + contentId + " 0 R >>");
    const stream = "BT /F1 15 Tf 35 590 Td (" + text + ") Tj ET\n";
    add("<< /Length " + Buffer.byteLength(stream) + " >>\nstream\n" + stream + "endstream");
  }
  add("<< /Type /Outlines /First 11 0 R /Last 12 0 R /Count 2 >>");
  add("<< /Title (The Silver Key) /Parent 10 0 R /Next 12 0 R /Dest [4 0 R /Fit] >>");
  add("<< /Title (Lighthouse) /Parent 10 0 R /Prev 11 0 R /Dest [6 0 R /Fit] >>");
  const infoId = add("<< /Title (" + pdfTitle + ") /Author (Test Fixture) >>");

  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = Buffer.byteLength(pdf);
    pdf += (index + 1) + " 0 obj\n" + body + "\nendobj\n";
    return offset;
  });
  const xref = Buffer.byteLength(pdf);
  pdf += "xref\n0 " + (offsets.length + 1) + "\n0000000000 65535 f \n";
  for (const offset of offsets) {
    pdf += String(offset).padStart(10, "0") + " 00000 n \n";
  }
  pdf += "trailer\n<< /Size " + (offsets.length + 1) + " /Root 1 0 R /Info " + infoId +
    " 0 R >>\nstartxref\n" + xref + "\n%%EOF\n";
  return Buffer.from(pdf, "ascii");
}