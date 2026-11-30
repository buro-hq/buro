import type { ReactElement } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

const components: Components = {
  a: ({ href, children }) => href
    ? <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>
    : <span>{children}</span>,
  // Agent-authored images remain links instead of making automatic network requests.
  img: ({ src, alt }) => typeof src === 'string' && src
    ? <a href={src} target="_blank" rel="noopener noreferrer">{alt || 'Image'}</a>
    : <span>{alt || 'Image'}</span>,
};
const plugins = [remarkGfm];

/** Renders Markdown prose without raw HTML, executable URLs or remote image loads. */
export const Markdown = ({ children }: { children: string }): ReactElement => (
  <div className="feature-markdown">
    <ReactMarkdown remarkPlugins={plugins} components={components} skipHtml>{children}</ReactMarkdown>
  </div>
);
