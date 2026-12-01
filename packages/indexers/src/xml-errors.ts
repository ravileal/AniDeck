/**
 * The one error the feed reader throws on structurally wrong input.
 *
 * Lives in its own module so the tag scanner (`xml-tags`) and the element walk (`xml-tree`) can
 * both raise it without importing each other.
 */
export class MalformedXmlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MalformedXmlError';
  }
}
