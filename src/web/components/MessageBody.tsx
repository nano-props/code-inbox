export function MessageBody({ text }: { text: string }) {
  return (
    <>
      {text.split(/(```[^\n]*\n[\s\S]*?(?:```|$))/g).map((part, index) => {
        if (!part.startsWith('```')) return <span key={index}>{part}</span>
        const newline = part.indexOf('\n')
        const language = part.slice(3, newline)
        return (
          <div class="code-block" key={index}>
            {language && <span>{language}</span>}
            <pre>
              <code>
                {part
                  .slice(newline + 1)
                  .replace(/```$/, '')
                  .trimEnd()}
              </code>
            </pre>
          </div>
        )
      })}
    </>
  )
}
