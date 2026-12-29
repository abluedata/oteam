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
          table: ({ children, ...props }) => (
            <div className="mira-task-table-wrap">
              <table {...props}>{children}</table>
            </div>
          ),
        }}
      >
        {children}
      </Markdown>
    </div>
  );
}
