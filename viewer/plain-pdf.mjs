import { STRINGS } from "../copy/runtime.mjs";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";

const key = PDFName.of;

// Remove only the attachment written by embedArchive. Refuse an unfamiliar
// structure rather than accidentally delivering the archive as the plain PDF.
export async function stripArchive(pdf, wacz) {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false, throwOnInvalidObject: true });
  const { catalog, context } = doc;
  const names = catalog.lookupMaybe(key("Names"), PDFDict);
  const embedded = names?.lookupMaybe(key("EmbeddedFiles"), PDFDict);
  const pairs = embedded?.lookupMaybe(key("Names"), PDFArray);
  const associated = catalog.lookupMaybe(key("AF"), PDFArray);
  const specRef = pairs?.get(1);
  const spec = specRef instanceof PDFRef ? context.lookupMaybe(specRef, PDFDict) : undefined;
  const files = spec?.lookupMaybe(key("EF"), PDFDict);
  const streamRef = files?.get(key("F"));
  const stream = streamRef instanceof PDFRef ? context.lookupMaybe(streamRef, PDFRawStream) : undefined;
  const raw = stream?.getContents();
  if (pairs?.size() !== 2 || associated?.size() !== 1 || associated.get(0) !== specRef ||
      pairs.get(0)?.decodeText?.() !== "archive.wacz" ||
      files?.get(key("UF")) !== streamRef || stream?.dict?.has(key("Filter")) !== false ||
      raw?.length !== wacz.length || !raw.every((byte, index) => byte === wacz[index])) {
    throw new Error(STRINGS.viewer.archive.download.plainPdf.cannotStripArchive);
  }
  names.delete(key("EmbeddedFiles"));
  catalog.delete(key("AF"));
  context.delete(specRef);
  context.delete(streamRef);
  return doc.save({ updateFieldAppearances: false });
}
