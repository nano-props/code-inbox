import { defineComponent, h } from 'vue'
import type { VNodeArrayChildren } from 'vue'
import MarkdownRender, { PreCodeNode, setCustomComponents, TableNode } from 'markstream-vue'
import type { ImageNodeProps, LinkNodeProps, PreCodeNodeProps } from 'markstream-vue'
import { usePreferences } from '#/web/stores/preferences.ts'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import 'markstream-vue/index.css'
import '#/web/components/markdown-reply.css'

const scope = 'code-inbox-reply'

interface LinkLabelNode {
  type: string
  raw: string
  content?: string
  code?: string
  alt?: string
  children?: LinkLabelNode[]
}

const inlineTags: ReadonlyMap<string, string> = new Map([
  ['strong', 'strong'],
  ['emphasis', 'em'],
  ['strikethrough', 'del'],
  ['inline_code', 'code'],
  ['highlight', 'mark'],
  ['insert', 'ins'],
  ['subscript', 'sub'],
  ['superscript', 'sup'],
])

function renderLinkLabel(node: LinkLabelNode): VNodeArrayChildren[number] {
  if (node.type === 'image') return node.alt || ''
  const text = node.children?.map(renderLinkLabel) ?? node.code ?? node.content ?? node.raw
  const tag = inlineTags.get(node.type)
  return tag ? h(tag, text) : text
}

setCustomComponents(scope, {
  code_block: (props: PreCodeNodeProps) => (
    <ScrollArea class="markdown-code-scroll" orientation="horizontal">
      <PreCodeNode node={props.node} loading={props.loading} />
    </ScrollArea>
  ),
  table: (props: InstanceType<typeof TableNode>['$props']) => (
    <ScrollArea class="markdown-table-scroll" orientation="horizontal">
      <TableNode {...props} style={{ minWidth: `${props.node.header.cells.length * 6}rem` }} />
    </ScrollArea>
  ),
  image: ({ node }: Pick<ImageNodeProps, 'node'>) => <span>{node.alt}</span>,
  link: ({ node }: Pick<LinkNodeProps, 'node'>) => {
    const label = node.children.length ? node.children.map(renderLinkLabel) : node.text || node.href
    if (!/^https?:\/\//i.test(node.href)) return <span>{label}</span>
    return (
      <a href={node.href} target="_blank" rel="noopener noreferrer" referrerpolicy="no-referrer">
        {label}
      </a>
    )
  },
})

const codeBlockProps = { showCopyButton: false }

export default defineComponent({
  name: 'MarkdownReply',
  props: {
    text: { type: String, required: true },
    final: { type: Boolean, required: true },
  },
  setup(props) {
    const preferences = usePreferences()

    return () => (
      <div class="markdown-reply">
        <MarkdownRender
          customId={scope}
          mode="chat"
          content={props.text}
          final={props.final}
          isDark={preferences.resolvedTheme === 'dark'}
          htmlPolicy="escape"
          smoothStreaming={false}
          fade={false}
          showTooltips={false}
          renderCodeBlocksAsPre
          codeBlockProps={codeBlockProps}
        />
      </div>
    )
  },
})
