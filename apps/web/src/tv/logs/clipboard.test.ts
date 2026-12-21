import { afterEach, describe, expect, it, vi } from 'vitest';
import { copyTextToClipboard } from './clipboard';

const stubClipboard = (value: unknown): void => {
  Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
};

const stubExecCommand = (impl?: () => boolean): void => {
  const target = document as Document & { execCommand?: unknown };
  if (impl === undefined) {
    Reflect.deleteProperty(target, 'execCommand');
    return;
  }
  target.execCommand = vi.fn(impl);
};

afterEach(() => {
  stubExecCommand(undefined);
  vi.restoreAllMocks();
});

describe('copyTextToClipboard', () => {
  it('uses navigator.clipboard first and skips execCommand when it succeeds', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    stubClipboard({ writeText });
    const exec = vi.fn(() => true);
    stubExecCommand(exec);

    await expect(copyTextToClipboard('linha 1\nlinha 2')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(writeText).toHaveBeenCalledWith('linha 1\nlinha 2');
    expect(exec).not.toHaveBeenCalled();
  });

  it('falls back to execCommand when clipboard rejects, cleans the textarea and restores focus', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('NotAllowedError'));
    stubClipboard({ writeText });
    const previous = document.createElement('button');
    document.body.appendChild(previous);
    previous.focus();
    let seen = { value: '', readOnly: false };
    const exec = vi.fn(() => {
      const area = document.querySelector('textarea');
      seen = {
        value: area?.value ?? '',
        readOnly: area?.hasAttribute('readonly') ?? false,
      };
      return true;
    });
    stubExecCommand(exec);

    await expect(copyTextToClipboard('texto exportado')).resolves.toBe(true);
    expect(writeText).toHaveBeenCalledWith('texto exportado');
    expect(exec).toHaveBeenCalledWith('copy');
    expect(seen).toEqual({ value: 'texto exportado', readOnly: true });
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
    expect(document.activeElement).toBe(previous);
    previous.remove();
  });

  it('uses execCommand when navigator.clipboard is absent', async () => {
    stubClipboard(undefined);
    const exec = vi.fn(() => true);
    stubExecCommand(exec);

    await expect(copyTextToClipboard('texto sem clipboard')).resolves.toBe(true);
    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('returns false without throwing when clipboard is absent and execCommand returns false', async () => {
    stubClipboard(undefined);
    const exec = vi.fn(() => false);
    stubExecCommand(exec);

    await expect(copyTextToClipboard('texto')).resolves.toBe(false);
    expect(exec).toHaveBeenCalledTimes(1);
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('returns false and cleans up when execCommand throws', async () => {
    stubClipboard(undefined);
    stubExecCommand(() => {
      throw new Error('copy blocked');
    });

    await expect(copyTextToClipboard('texto')).resolves.toBe(false);
    expect(document.querySelectorAll('textarea')).toHaveLength(0);
  });

  it('falls back when clipboard writeText throws synchronously and handles a missing execCommand', async () => {
    stubClipboard({
      writeText: () => {
        throw new Error('insecure context');
      },
    });
    stubExecCommand();

    await expect(copyTextToClipboard('texto')).resolves.toBe(false);
  });
});
