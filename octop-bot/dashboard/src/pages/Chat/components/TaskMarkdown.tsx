import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function TaskMarkdown({ children }: { children: string }) {
  return (
    <div style={{ overflowX: "auto", whiteSpace: "normal" }}>
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          img: ({ alt }) => <span>{alt}</span>,
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer">
              {children}
            </a>
          ),
        }}
      >
        {children}
      </Markdown>
    </div>
  );
}
