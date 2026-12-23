import { STRINGS } from "../../copy/runtime.mjs";
import {
  PDFDocument,
  PDFDict,
  PDFHexString,
  PDFName,
  PDFRawStream,
} from "pdf-lib";

const name = PDFName.of;
const enc = new TextEncoder();
const zipHead = [0x50, 0x4b, 3, 4];

function locate(haystack, needle) {
  let cursor = 0;
  while ((cursor = haystack.indexOf(needle[0], cursor)) !== -1) {
    if (needle.every((byte, i) => haystack[cursor + i] === byte)) return cursor;
    cursor++;
  }
  return -1;
}

export async function embedArchive(pdf, wacz) {
  if (!zipHead.every((byte, i) => wacz[i] === byte))
    throw new Error(STRINGS.extension.capture.pack.recorderDidNotReturnAWACZZIP);
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const ctx = doc.context;
  const filename = PDFHexString.fromText("archive.wacz");
  // Writer preserves PDFRawStream bytes; it does not apply an implicit Filter.
  const marker = `upweb-${crypto.randomUUID()}`;
  const stream = PDFRawStream.of(
    ctx.obj({
      Type: "EmbeddedFile",
      Subtype: "application/wacz",
      Params: { Size: wacz.length },
      UpwebMarker: name(marker),
    }),
    wacz,
  );
  const ref = ctx.register(stream);
  const spec = ctx.register(
    ctx.obj({
      Type: "Filespec",
      F: filename,
      UF: filename,
      Desc: PDFHexString.fromText(STRINGS.extension.capture.pack.originalWebArchiveWACZ),
      EF: { F: ref, UF: ref },
      AFRelationship: "Supplement",
    }),
  );
  const namesKey = name("Names");
  const names = doc.catalog.lookupMaybe(namesKey, PDFDict) ?? ctx.obj({});
  if (names.has(name("EmbeddedFiles")))
    throw new Error(STRINGS.extension.capture.pack.inputPDFAlreadyHasAnAttachmentName);
  if (doc.catalog.has(name("AF")))
    throw new Error(STRINGS.extension.capture.pack.inputPDFAlreadyHasAssociatedFiles);
  names.set(name("EmbeddedFiles"), ctx.obj({ Names: [filename, spec] }));
  doc.catalog.set(namesKey, names);
  doc.catalog.set(name("AF"), ctx.obj([spec]));
  const bytes = await doc.save({
    useObjectStreams: false,
    updateFieldAppearances: false,
  });
  const markerOffset = locate(bytes, enc.encode(`/UpwebMarker /${marker}\n`));
  const streamOffset =
    markerOffset < 0
      ? -1
      : locate(
          bytes.subarray(markerOffset, markerOffset + 256),
          enc.encode("\nstream\n"),
        );
  if (streamOffset < 0)
    throw new Error(STRINGS.extension.capture.pack.couldNotLocateTheRawArchiveStream);
  const start = markerOffset + streamOffset + 8;
  if (
    start + wacz.length > bytes.length ||
    !wacz.every((byte, i) => bytes[start + i] === byte)
  ) {
    throw new Error(STRINGS.extension.capture.pack.embeddedPDFBytesDoNotMatchThe);
  }
  return { bytes, start, length: wacz.length };
}
