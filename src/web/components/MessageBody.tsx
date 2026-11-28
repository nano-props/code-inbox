import { defineAsyncComponent, defineComponent } from 'vue'
import type { Message } from '../../shared/chat.ts'

const PlainMessage = defineComponent({
  inheritAttrs: false,
  props: { text: { type: String, required: true } },
  setup: (props) => () => <span>{props.text}</span>,
})

const MarkdownReply = defineAsyncComponent({
  loader: () =>
    import('./MarkdownReply.tsx').then(
      (module) => module.default,
      () => PlainMessage,
    ),
  loadingComponent: PlainMessage,
  delay: 0,
})

export function MessageBody({ message }: { message: Message }) {
  if (message.role === 'user') return <PlainMessage text={message.text} />
  return <MarkdownReply text={message.text} final={!message.streaming} />
}
