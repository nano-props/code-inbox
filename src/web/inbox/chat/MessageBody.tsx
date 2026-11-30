import { computed, defineComponent, h, shallowRef } from 'vue'
import type { Component } from 'vue'
import type { Message } from '#/shared/threads.ts'

const PlainMessage = defineComponent({
  inheritAttrs: false,
  props: { text: { type: String, required: true } },
  setup: (props) => () => <span>{props.text}</span>,
})

const replyRenderer = shallowRef<Component>()
export const repliesReady = computed(() => Boolean(replyRenderer.value))
let loadingReplies: Promise<void> | undefined

export function prepareReplies() {
  loadingReplies ??= import('#/web/inbox/chat/MarkdownReply.tsx').then(
    (module) => { replyRenderer.value = module.default },
    () => { replyRenderer.value = PlainMessage },
  )
}

export function MessageBody({ message }: { message: Message }) {
  if (message.role === 'user') return <PlainMessage text={message.text} />
  const Reply = replyRenderer.value
  return Reply ? h(Reply, { text: message.text, final: !message.streaming }) : null
}
