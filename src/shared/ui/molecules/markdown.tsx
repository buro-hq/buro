import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { t } from '@/shared/i18n';

const CodeBlock = ({ children, source = false }: { children?: ReactNode; source?: boolean }): ReactElement => {
  const content = useRef<HTMLPreElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [status, setStatus] = useState('');
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (): Promise<void> => {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(content.current?.textContent ?? '');
      setStatus(t('Copied'));
      timer.current = setTimeout(() => setStatus(''), 2500);
    } catch {
      if (content.current) {
        const range = document.createRange();
        range.selectNodeContents(content.current);
        const selection = window.getSelection();
        selection?.removeAllRanges();
        selection?.addRange(range);
      }

      setStatus(t('Text selected. Copy with your keyboard.'));
    }
  };
  return (
    <div className="feature-code-block">
      <div className="feature-code-toolbar">
        <span role="status">{status}</span>
        <button type="button" onClick={() => void copy()}>{t(source ? 'Copy source' : 'Copy code')}</button>
      </div>
      <pre ref={content}>{children}</pre>
    </div>
  );
};

const components: Components = {
  pre: ({ children }) => <CodeBlock>{children}</CodeBlock>,
  a: ({ href, children }) => href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  // Agent-authored images remain links instead of making automatic network requests.
  img: ({ src, alt }) => typeof src === 'string' && src
    ? <a href={src} target="_blank" rel="noopener noreferrer">{alt || 'Image'}</a>
    : <span>{alt || 'Image'}</span>,
};
const plugins = [remarkGfm];

/** Preserves source text while rendering prose without executable HTML or remote image loads. */
export const Markdown = ({ children, sourceToggle = false }: { children: string; sourceToggle?: boolean }): ReactElement => {
  const [source, setSource] = useState(false);
  return (
    <div className="feature-text-view">
      {sourceToggle && (
        <div className="feature-text-controls" role="group" aria-label={t('Text display')}>
          <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>{t('Markdown')}</button>
          <button type="button" aria-pressed={source} onClick={() => setSource(true)}>{t('Source')}</button>
        </div>
      )}
      {source && sourceToggle
        ? <div className="feature-markdown-source"><CodeBlock source><code>{children}</code></CodeBlock></div>
        : (
            <div className="feature-markdown">
              <ReactMarkdown remarkPlugins={plugins} components={components} skipHtml>{children}</ReactMarkdown>
            </div>
          )}
    </div>
  );
};
