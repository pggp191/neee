declare module 'pdfjs-dist/legacy/build/pdf.mjs' {
  export const OPS: {
    paintImageXObject: number;
    paintImageXObjectRepeat: number;
    paintInlineImageXObject: number;
    paintJpegXObject: number;
  };

  export function getDocument(src: {
    data: Uint8Array | ArrayBuffer;
    useSystemFonts?: boolean;
    isEvalSupported?: boolean;
    disableFontFace?: boolean;
    verbosity?: number;
  }): { promise: Promise<PdfJsDocument> };

  export type PdfJsDocument = {
    numPages: number;
    getPage(n: number): Promise<PdfJsPage>;
    destroy(): Promise<void>;
  };

  export type PdfJsPage = {
    getTextContent(): Promise<{
      items: Array<{
        str?: string;
        width?: number;
        height?: number;
        transform?: number[];
        hasEOL?: boolean;
      }>;
    }>;
    getOperatorList(): Promise<{ fnArray: number[]; argsArray: unknown[][] }>;
    objs: { get: (name: string, callback: (obj: unknown) => void) => void };
  };
}
