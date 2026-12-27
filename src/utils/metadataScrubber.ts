export interface MetadataField {
  label: string;
  value: string;
}

export interface MetadataInspection {
  format: 'jpeg' | 'png' | 'webp' | 'gif' | 'unknown';
  hasMetadata: boolean;
  categories: string[]; // e.g. ['EXIF', 'GPS', 'XMP', 'IPTC', 'Comment', 'PNG Text']
  fields: MetadataField[];
  metadataBytes: number;
}

export interface StripResult {
  blob: Blob;
  removedBytes: number;
  removedCategories: string[];
  wasModified: boolean;
}

function readUint16BE(view: DataView, offset: number): number {
  return view.getUint16(offset, false);
}

function readUint32BE(view: DataView, offset: number): number {
  return view.getUint32(offset, false);
}

function readUint32LE(view: DataView, offset: number): number {
  return view.getUint32(offset, true);
}

function asciiAt(bytes: Uint8Array, start: number, len: number): string {
  let out = '';
  const end = Math.min(bytes.length, start + len);
  for (let i = start; i < end; i++) {
    const c = bytes[i];
    if (c === 0) break;
    out += c >= 32 && c <= 126 ? String.fromCharCode(c) : '';
  }
  return out.trim();
}

export function detectFormat(bytes: Uint8Array): MetadataInspection['format'] {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'png';
  }
  if (
    bytes.length >= 12 &&
    asciiAt(bytes, 0, 4) === 'RIFF' &&
    asciiAt(bytes, 8, 4) === 'WEBP'
  ) {
    return 'webp';
  }
  if (bytes.length >= 6 && (asciiAt(bytes, 0, 6) === 'GIF87a' || asciiAt(bytes, 0, 6) === 'GIF89a')) {
    return 'gif';
  }
  return 'unknown';
}

function parseExifFields(bytes: Uint8Array, tiffStart: number, length: number): { fields: MetadataField[]; hasGps: boolean } {
  const fields: MetadataField[] = [];
  let hasGps = false;
  if (tiffStart + 8 > bytes.length || length < 8) return { fields, hasGps };

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const byteOrder = asciiAt(bytes, tiffStart, 2);
  const littleEndian = byteOrder === 'II';
  if (!littleEndian && byteOrder !== 'MM') return { fields, hasGps };

  const get16 = (off: number) => (off + 2 <= bytes.length ? view.getUint16(off, littleEndian) : 0);
  const get32 = (off: number) => (off + 4 <= bytes.length ? view.getUint32(off, littleEndian) : 0);

  const ifd0Offset = get32(tiffStart + 4);
  const ifd0Start = tiffStart + ifd0Offset;
  if (ifd0Start + 2 > bytes.length) return { fields, hasGps };

  const entryCount = get16(ifd0Start);
  const tagNames: Record<number, string> = {
    0x010f: 'Camera Make',
    0x0110: 'Camera Model',
    0x0131: 'Software',
    0x0132: 'Date/Time',
    0x013b: 'Artist',
    0x8298: 'Copyright',
  };

  for (let i = 0; i < Math.min(entryCount, 64); i++) {
    const entryOff = ifd0Start + 2 + i * 12;
    if (entryOff + 12 > bytes.length) break;
    const tag = get16(entryOff);
    const type = get16(entryOff + 2);
    const count = get32(entryOff + 4);

    if (tag === 0x8825) {
      hasGps = true;
      continue;
    }

    const label = tagNames[tag];
    if (label && type === 2 && count > 0 && count < 256) {
      const valueOff = count <= 4 ? entryOff + 8 : tiffStart + get32(entryOff + 8);
      if (valueOff + count <= bytes.length) {
        const val = asciiAt(bytes, valueOff, count);
        if (val) fields.push({ label, value: val });
      }
    }
  }

  return { fields, hasGps };
}

export async function inspectMetadata(file: File | Blob): Promise<MetadataInspection> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const format = detectFormat(bytes);

  const categories = new Set<string>();
  const fields: MetadataField[] = [];
  let metadataBytes = 0;

  if (format === 'jpeg') {
    let offset = 2;
    while (offset + 4 <= bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      if (marker === 0xda || marker === 0xd9) break; // SOS or EOI
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        offset += 2;
        continue;
      }
      const segLen = readUint16BE(view, offset + 2);
      if (segLen < 2 || offset + 2 + segLen > bytes.length) break;

      if (marker === 0xe1) {
        metadataBytes += segLen + 2;
        const header = asciiAt(bytes, offset + 4, 6);
        if (header === 'Exif') {
          categories.add('EXIF');
          const parsed = parseExifFields(bytes, offset + 10, segLen - 8);
          fields.push(...parsed.fields);
          if (parsed.hasGps) {
            categories.add('GPS');
            fields.push({ label: 'GPS Location', value: 'Embedded coordinates detected' });
          }
        } else if (asciiAt(bytes, offset + 4, 28).includes('ns.adobe.com/xap')) {
          categories.add('XMP');
        } else {
          categories.add('APP1');
        }
      } else if (marker === 0xed) {
        metadataBytes += segLen + 2;
        categories.add('IPTC');
      } else if (marker === 0xfe) {
        metadataBytes += segLen + 2;
        categories.add('Comment');
        const comment = asciiAt(bytes, offset + 4, Math.min(segLen - 2, 120));
        if (comment) fields.push({ label: 'JPEG Comment', value: comment });
      } else if (marker >= 0xe2 && marker <= 0xef && marker !== 0xe2) {
        metadataBytes += segLen + 2;
        categories.add(`APP${marker - 0xe0}`);
      }

      offset += 2 + segLen;
    }
  } else if (format === 'png') {
    let offset = 8;
    const textChunks = new Set(['tEXt', 'iTXt', 'zTXt']);
    while (offset + 12 <= bytes.length) {
      const len = readUint32BE(view, offset);
      const type = asciiAt(bytes, offset + 4, 4);
      if (offset + 12 + len > bytes.length) break;

      if (type === 'eXIf') {
        categories.add('EXIF');
        metadataBytes += len + 12;
      } else if (textChunks.has(type)) {
        categories.add('PNG Text');
        metadataBytes += len + 12;
        if (type === 'tEXt' && len > 0) {
          const raw = asciiAt(bytes, offset + 8, Math.min(len, 160));
          if (raw) {
            const nullIdx = bytes.indexOf(0, offset + 8);
            if (nullIdx > offset + 8 && nullIdx < offset + 8 + len) {
              const key = asciiAt(bytes, offset + 8, nullIdx - (offset + 8));
              const val = asciiAt(bytes, nullIdx + 1, Math.min(offset + 8 + len - (nullIdx + 1), 120));
              if (key && val) fields.push({ label: key, value: val });
            }
          }
        }
      } else if (type === 'tIME') {
        categories.add('Timestamp');
        metadataBytes += len + 12;
      }

      if (type === 'IEND') break;
      offset += 12 + len;
    }
  } else if (format === 'webp') {
    let offset = 12;
    while (offset + 8 <= bytes.length) {
      const fourcc = asciiAt(bytes, offset, 4);
      const chunkSize = readUint32LE(view, offset + 4);
      const paddedSize = chunkSize + (chunkSize % 2);
      if (fourcc === 'EXIF') {
        categories.add('EXIF');
        metadataBytes += 8 + paddedSize;
      } else if (fourcc === 'XMP ') {
        categories.add('XMP');
        metadataBytes += 8 + paddedSize;
      }
      offset += 8 + paddedSize;
    }
  }

  return {
    format,
    hasMetadata: categories.size > 0,
    categories: Array.from(categories),
    fields: fields.slice(0, 12),
    metadataBytes,
  };
}

export async function stripMetadataLossless(file: File | Blob, mimeType?: string): Promise<StripResult> {
  const buffer = await file.arrayBuffer();
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const format = detectFormat(bytes);
  const outMime = mimeType || file.type || 'application/octet-stream';

  const removedCategories = new Set<string>();

  if (format === 'jpeg') {
    const chunks: Uint8Array[] = [bytes.slice(0, 2)]; // SOI
    let offset = 2;
    let removedBytes = 0;

    while (offset + 2 <= bytes.length) {
      if (bytes[offset] !== 0xff) {
        chunks.push(bytes.slice(offset));
        break;
      }
      const marker = bytes[offset + 1];
      if (marker === 0xda) {
        // SOS: copy rest of image stream
        chunks.push(bytes.slice(offset));
        break;
      }
      if (marker === 0xd9) {
        chunks.push(bytes.slice(offset, offset + 2));
        break;
      }
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7)) {
        chunks.push(bytes.slice(offset, offset + 2));
        offset += 2;
        continue;
      }
      if (offset + 4 > bytes.length) {
        chunks.push(bytes.slice(offset));
        break;
      }
      const segLen = readUint16BE(view, offset + 2);
      const totalSegLen = 2 + segLen;
      if (segLen < 2 || offset + totalSegLen > bytes.length) {
        chunks.push(bytes.slice(offset));
        break;
      }

      const shouldDrop =
        marker === 0xe1 || // EXIF / XMP
        marker === 0xed || // IPTC
        marker === 0xfe || // Comment
        (marker >= 0xe3 && marker <= 0xef && marker !== 0xee); // APP3..APP15 except APP14 (Adobe)

      if (shouldDrop) {
        removedBytes += totalSegLen;
        if (marker === 0xe1) removedCategories.add('EXIF/XMP');
        else if (marker === 0xed) removedCategories.add('IPTC');
        else if (marker === 0xfe) removedCategories.add('Comment');
        else removedCategories.add(`APP${marker - 0xe0}`);
      } else {
        chunks.push(bytes.slice(offset, offset + totalSegLen));
      }
      offset += totalSegLen;
    }

    if (removedBytes === 0) {
      return { blob: file, removedBytes: 0, removedCategories: [], wasModified: false };
    }
    return {
      blob: new Blob(chunks as BlobPart[], { type: 'image/jpeg' }),
      removedBytes,
      removedCategories: Array.from(removedCategories),
      wasModified: true,
    };
  }

  if (format === 'png') {
    const chunks: Uint8Array[] = [bytes.slice(0, 8)]; // PNG signature
    let offset = 8;
    let removedBytes = 0;
    const dropTypes = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

    while (offset + 12 <= bytes.length) {
      const len = readUint32BE(view, offset);
      const type = asciiAt(bytes, offset + 4, 4);
      const totalChunkLen = 12 + len;
      if (offset + totalChunkLen > bytes.length) {
        chunks.push(bytes.slice(offset));
        break;
      }

      if (dropTypes.has(type)) {
        removedBytes += totalChunkLen;
        removedCategories.add(type === 'eXIf' ? 'EXIF' : type === 'tIME' ? 'Timestamp' : 'PNG Text');
      } else {
        chunks.push(bytes.slice(offset, offset + totalChunkLen));
      }
      offset += totalChunkLen;
      if (type === 'IEND') break;
    }

    if (removedBytes === 0) {
      return { blob: file, removedBytes: 0, removedCategories: [], wasModified: false };
    }
    return {
      blob: new Blob(chunks as BlobPart[], { type: 'image/png' }),
      removedBytes,
      removedCategories: Array.from(removedCategories),
      wasModified: true,
    };
  }

  if (format === 'webp') {
    const chunks: Uint8Array[] = [];
    let offset = 12;
    let removedBytes = 0;
    let payloadSize = 4; // 'WEBP'

    while (offset + 8 <= bytes.length) {
      const fourcc = asciiAt(bytes, offset, 4);
      const chunkSize = readUint32LE(view, offset + 4);
      const paddedSize = chunkSize + (chunkSize % 2);
      const totalChunkLen = 8 + paddedSize;
      if (offset + totalChunkLen > bytes.length) break;

      if (fourcc === 'EXIF' || fourcc === 'XMP ') {
        removedBytes += totalChunkLen;
        removedCategories.add(fourcc.trim());
      } else {
        const chunkCopy = bytes.slice(offset, offset + totalChunkLen);
        if (fourcc === 'VP8X' && chunkCopy.length >= 12) {
          // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags
          chunkCopy[8] = chunkCopy[8] & ~0x0c;
        }
        chunks.push(chunkCopy);
        payloadSize += totalChunkLen;
      }
      offset += totalChunkLen;
    }

    if (removedBytes === 0) {
      return { blob: file, removedBytes: 0, removedCategories: [], wasModified: false };
    }

    const header = new Uint8Array(12);
    header.set(bytes.slice(0, 12), 0);
    const headerView = new DataView(header.buffer);
    headerView.setUint32(4, payloadSize, true);

    return {
      blob: new Blob([header, ...chunks] as BlobPart[], { type: 'image/webp' }),
      removedBytes,
      removedCategories: Array.from(removedCategories),
      wasModified: true,
    };
  }

  return {
    blob: new Blob([buffer], { type: outMime }),
    removedBytes: 0,
    removedCategories: [],
    wasModified: false,
  };
}
