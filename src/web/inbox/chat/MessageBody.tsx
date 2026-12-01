import { defineComponent, h, shallowRef } from 'vue'
import type { Component } from 'vue'
import type { Message } from '#/shared/threads.ts'

const PlainMessage = defineComponent({
  inheritAttrs: false,
  props: { text: { type: String, required: true } },
  setup: (props) => () => <span>{props.text}</span>,
})

const replyRenderer = shallowRef<Component>()
let loadingReplies: Promise<void> | undefined

export function prepareReplies() {
  loadingReplies ??= import('#/web/inbox/chat/MarkdownReply.tsx').then(
    (module) => { replyRenderer.value = module.default },
    () => {},
  )
}

export function MessageBody({ message }: { message: Message }) {
  if (message.role === 'assistant') {
    prepareReplies()
    const Reply = replyRenderer.value
    if (Reply) return h(Reply, { text: message.text, final: !message.streaming })
  }
  return <PlainMessage text={message.text} />
}
