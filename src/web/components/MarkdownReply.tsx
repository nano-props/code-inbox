import { defineComponent, h, ref } from 'vue'
import type { PropType, VNodeArrayChildren } from 'vue'
import MarkdownRender, { PreCodeNode, setCustomComponents, TableNode } from 'markstream-vue'
import type { ImageNodeProps, LinkNodeProps, PreCodeNodeProps } from 'markstream-vue'
import { t } from '#/web/i18n/index.ts'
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

const ReplyImage = defineComponent({
  props: { node: { type: Object as PropType<ImageNodeProps['node']>, required: true } },
  setup(props) {
    const show = ref(false)
    return () => {
      const { alt, src, title, loading } = props.node
      if (loading || !/^https?:\/\//i.test(src)) return <span>{alt}</span>
      return (
        <>
          <button
            class="markdown-image-button"
            type="button"
            aria-expanded={show.value}
            onClick={() => { show.value = !show.value }}
          >
            {t(show.value ? 'hideImage' : 'showImage')}{alt && ` · ${alt}`}
          </button>
          {show.value && <img class="markdown-image" src={src} alt={alt} title={title ?? undefined} referrerpolicy="no-referrer" />}
        </>
      )
    }
  },
})

setCustomComponents(scope, {
  code_block: (props: PreCodeNodeProps) => (
    <ScrollArea class="markdown-code-scroll" orientation="horizontal" passVerticalWheel>
      <PreCodeNode node={props.node} loading={props.loading} />
    </ScrollArea>
  ),
  table: (props: InstanceType<typeof TableNode>['$props']) => (
    <ScrollArea class="markdown-table-scroll" orientation="horizontal" passVerticalWheel>
      <TableNode {...props} style={{ minWidth: `${props.node.header.cells.length * 6}rem` }} />
    </ScrollArea>
  ),
  image: ({ node }: Pick<ImageNodeProps, 'node'>) => <ReplyImage key={node.src} node={node} />,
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
          batchRendering={!props.final}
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
