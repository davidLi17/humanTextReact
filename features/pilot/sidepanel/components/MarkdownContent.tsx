import React, { useMemo } from 'react';
import { copyCode, parseMarkdown } from '../utils/markdown';

type MarkdownContentProps = {
  content: string;
  streaming?: boolean;
  className?: string;
};

export const MarkdownContent: React.FC<MarkdownContentProps> = ({ content, streaming = false, className }) => {
  const html = useMemo(() => parseMarkdown(content), [content]);

  const handleClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('.copy-button');
    if (button instanceof HTMLButtonElement && event.currentTarget.contains(button)) {
      event.preventDefault();
      void copyCode(button);
    }
  };

  return (
    <div className={`markdown-content${className ? ` ${className}` : ''}`} onClick={handleClick}>
      <div className="markdown-body" dangerouslySetInnerHTML={{ __html: html }} />
      {streaming && <span className="typing-caret" />}
    </div>
  );
};
