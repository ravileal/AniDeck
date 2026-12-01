/**
 * Element walk for the feed reader: one pass over the source, one mutable tree out.
 *
 * The walk classifies each `<` (comment, CDATA, processing instruction, declaration, closing tag,
 * opening tag), hands the construct to a scanner that knows how to consume it, and keeps the
 * stack of open elements. Structural faults — mismatched or unexpected closing tags, text outside
 * the root, a second root, an unclosed element — throw `MalformedXmlError`; nothing is repaired.
 */
import { decodeEntities } from './xml-entities.js';
import { MalformedXmlError } from './xml-errors.js';
import type { StartTag } from './xml-tags.js';
import { findDoctypeEnd, readStartTag } from './xml-tags.js';

export interface XmlElement {
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlElement[];
  /** Own text, CDATA included, entity-decoded. */
  readonly text: string;
}

interface MutableElement {
  name: string;
  attrs: Record<string, string>;
  children: MutableElement[];
  text: string[];
}

/** Parse a document and return its root element. Throws `MalformedXmlError`. */
export function parseXml(source: string): XmlElement {
  return freeze(new XmlTreeReader(source).read());
}

class XmlTreeReader {
  private readonly stack: MutableElement[] = [];
  private root: MutableElement | null = null;
  private index = 0;

  constructor(private readonly source: string) {}

  read(): MutableElement {
    while (this.index < this.source.length) this.readChunk();
    return this.finish();
  }

  /** Consume the text up to the next `<`, then the markup (or tag) that starts there. */
  private readChunk(): void {
    const lt = this.source.indexOf('<', this.index);
    if (lt === -1) {
      this.appendText(this.source.slice(this.index), true);
      this.index = this.source.length;
      return;
    }
    this.appendText(this.source.slice(this.index, lt), true);
    this.index = this.readMarkup(lt);
  }

  /** Dispatch on the markup kind and return the index just past it. */
  private readMarkup(lt: number): number {
    if (this.source.startsWith('<!--', lt)) {
      return this.skipUntil(lt + 4, '-->', 'unterminated comment');
    }
    if (this.source.startsWith('<![CDATA[', lt)) return this.readCdata(lt);
    if (this.source.startsWith('<?', lt)) {
      return this.skipUntil(lt + 2, '?>', 'unterminated processing instruction');
    }
    if (this.source.startsWith('</', lt)) return this.closeElement(lt);
    if (this.source.startsWith('<!', lt)) return findDoctypeEnd(this.source, lt + 2);
    return this.openElement(lt);
  }

  /** Skip a construct delimited by `terminator`, returning the index just past it. */
  private skipUntil(start: number, terminator: string, message: string): number {
    const end = this.source.indexOf(terminator, start);
    if (end === -1) throw new MalformedXmlError(message);
    return end + terminator.length;
  }

  private readCdata(lt: number): number {
    const end = this.source.indexOf(']]>', lt + 9);
    if (end === -1) throw new MalformedXmlError('unterminated CDATA section');
    if (this.stack.length === 0) throw new MalformedXmlError('CDATA outside the root element');
    this.appendText(this.source.slice(lt + 9, end), false);
    return end + 3;
  }

  private closeElement(lt: number): number {
    const end = this.source.indexOf('>', lt + 2);
    if (end === -1) throw new MalformedXmlError('unterminated closing tag');
    const name = this.source.slice(lt + 2, end).trim();
    const current = this.stack.pop();
    if (current === undefined) throw new MalformedXmlError(`unexpected closing tag </${name}>`);
    if (current.name !== name) {
      throw new MalformedXmlError(`closing tag </${name}> does not match <${current.name}>`);
    }
    return end + 1;
  }

  private openElement(lt: number): number {
    const tag = readStartTag(this.source, lt + 1);
    const element = createElement(tag);
    const parent = this.stack[this.stack.length - 1];
    if (parent !== undefined) parent.children.push(element);
    else this.attachRoot(element, tag.name);
    if (!tag.selfClosing) this.stack.push(element);
    return tag.end;
  }

  private attachRoot(element: MutableElement, name: string): void {
    if (this.root !== null) throw new MalformedXmlError(`second root element <${name}>`);
    this.root = element;
  }

  private appendText(raw: string, decode: boolean): void {
    if (raw === '') return;
    const current = this.stack[this.stack.length - 1];
    if (current === undefined) {
      if (raw.trim() !== '') throw new MalformedXmlError('text outside the root element');
      return;
    }
    current.text.push(decode ? decodeEntities(raw) : raw);
  }

  private finish(): MutableElement {
    const unclosed = this.stack[this.stack.length - 1];
    if (unclosed !== undefined) throw new MalformedXmlError(`unclosed element <${unclosed.name}>`);
    if (this.root === null) throw new MalformedXmlError('no root element');
    return this.root;
  }
}

function createElement(tag: StartTag): MutableElement {
  return { name: tag.name, attrs: tag.attrs, children: [], text: [] };
}

function freeze(element: MutableElement): XmlElement {
  return {
    name: element.name,
    attrs: Object.freeze({ ...element.attrs }),
    children: element.children.map(freeze),
    text: element.text.join(''),
  };
}
