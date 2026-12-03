import { Check, ChevronRight, Circle, CircleMinus, CircleX, ListChecks, LoaderCircle } from '@lucide/vue'
import { defineComponent, ref, watch } from 'vue'
import type { PropType } from 'vue'
import type { ActivityDetails, ActivityItem, Turn } from '#/shared/threads.ts'
import type { MessageKey } from '#/web/i18n/en.ts'
import { t } from '#/web/i18n/index.ts'
import { FileChangeList } from '#/web/inbox/chat/FileChangeList.tsx'
import { ScrollArea } from '#/web/components/ScrollArea.tsx'
import './turn-progress.css'

const actionLabels = {
  read: 'activityRead',
  list: 'activityList',
  search: 'activitySearch',
  command: 'activityCommand',
  files: 'activityFiles',
  tool: 'activityTool',
  webSearch: 'activityWebSearch',
  agent: 'activityAgent',
} as const satisfies Record<Exclude<ActivityItem['kind'], 'summary'>, MessageKey>

function actionText(item: Exclude<ActivityItem, { kind: 'summary' }>) {
  const action = t(actionLabels[item.kind])
  const count = item.details?.type === 'files' ? item.details.total : item.details?.reads?.total
  const context = count ? t('activityFileCount', { count }) : item.label
  return context ? `${action} · ${context}` : action
}

const indicators = {
  pending: { icon: Circle, label: 'activityPending' },
  inProgress: { icon: LoaderCircle, label: 'activityInProgress' },
  completed: { icon: Check, label: 'activityDone', color: 'text-success-text' },
  failed: { icon: CircleX, label: 'activityFailed', color: 'text-danger-text' },
  declined: { icon: CircleMinus, label: 'activityDeclined' },
  interrupted: { icon: CircleMinus, label: 'activityInterrupted' },
} as const

function indicator(status: keyof typeof indicators) {
  const indicator = indicators[status]
  const { icon: Icon, label } = indicator
  return (
    <span class={['flex-none', 'color' in indicator && indicator.color]}>
      <Icon size={13} aria-hidden="true" class={status === 'inProgress' ? 'activity-spinner' : undefined} />
      <span class="sr-only">{t(label)}</span>
    </span>
  )
}

function previewText(text: string) {
  return text.trim().split('\n', 1)[0].replace(/^#+\s+/, '').replace(/\*\*/g, '')
}

function renderActionDetails(details: ActivityDetails) {
  if (details.type === 'files') {
    const remaining = details.total - details.changes.length
    return (
      <>
        <FileChangeList changes={details.changes} />
        {remaining > 0 && <p>{t('activityMoreFiles', { count: remaining })}</p>}
      </>
    )
  }
  const reads = details.reads
  const remaining = reads ? reads.total - reads.paths.length : 0
  return (
    <>
      {reads && (
        <>
          <strong class="font-semibold text-ink">{t('activityReadPaths')}</strong>
          <ul class={[progressListClass, 'text-ink']}>
            {reads.paths.map((path) => <li key={path}><code>{path}</code></li>)}
          </ul>
          {remaining > 0 && <p>{t('activityMoreFiles', { count: remaining })}</p>}
        </>
      )}
      {details.cwd && (
        <dl class="flex flex-wrap gap-x-2">
          <dt class="flex-none">{t('approvalWorkingDirectory')}</dt>
          <dd class="min-w-0"><code>{details.cwd}</code></dd>
        </dl>
      )}
      {details.command && <pre class="text-ink whitespace-pre-wrap wrap-anywhere"><code>{details.command}</code></pre>}
      {details.truncated && <p>{t('activityCommandTruncated')}</p>}
    </>
  )
}

function renderAction(item: Exclude<ActivityItem, { kind: 'summary' }>, active: boolean) {
  const { details } = item
  const Row = details ? 'summary' : 'div'
  const row = (
    <Row class={[
      'grid min-h-[1.8rem] grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 px-[0.35rem] py-[0.15rem]',
      details && 'turn-progress-action-summary list-none rounded-sm [&:hover]:bg-hover',
    ]}>
      {indicator(!active && item.status === 'inProgress' ? 'interrupted' : item.status)}
      <span>{actionText(item)}</span>
      {details && <ChevronRight size={13} aria-hidden="true" class="turn-progress-action-chevron flex-none" />}
    </Row>
  )
  return (
    <li key={item.id}>
      {details ? (
        <details class="turn-progress-action">
          {row}
          <div class="grid gap-[0.45rem] min-w-0 mt-[0.2rem] mb-[0.35rem] ms-[1.2rem] py-2 px-[0.65rem] border border-line rounded-md bg-control">{renderActionDetails(details)}</div>
        </details>
      ) : row}
    </li>
  )
}

const progressClass = 'w-[min(100%,42rem)] min-w-0 text-inbox-sm text-muted'
const progressListClass = 'grid min-w-0 gap-[0.35rem]'

function renderProgress({ turn, elapsed, awaitingApproval, liveReady }: {
  turn: Turn
  elapsed: number
  awaitingApproval: boolean
  liveReady: boolean
}) {
  const active = turn.status === 'inProgress'
  const liveProgress = active && liveReady
  const { items = [], plan } = turn.activity ?? {}
  const hasDetails = Boolean(items.length || plan?.steps.length || plan?.explanation)
  const status = liveProgress ? t(awaitingApproval ? 'activityAwaitingApproval' : 'working') : t('activityLog')
  const latest = items.at(-1)
  const activeStep = plan?.steps.find((step) => step.status === 'inProgress')
  const preview = latest?.kind === 'summary'
    ? previewText(latest.sections.findLast(Boolean) ?? '')
    : latest ? actionText(latest) : activeStep?.step
  const StatusIcon = liveProgress
    ? awaitingApproval ? Circle : LoaderCircle
    : ListChecks
  const timer = liveProgress && elapsed >= 5 && (
    <time class="turn-progress-elapsed ms-auto flex-none tabular-nums" datetime={`PT${elapsed}S`}>
      {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
    </time>
  )

  if (!hasDetails) {
    return liveProgress ? (
      <p class={[progressClass, 'flex items-center gap-2']}>
        <StatusIcon size={15} aria-hidden="true" class={['flex-none', !awaitingApproval && 'activity-spinner']} />
        <span role="status">{status}</span>
        {timer}
      </p>
    ) : null
  }

  return (
    <details class={[progressClass, 'turn-progress rounded-panel border border-edge/60 bg-muted-surface/20']}>
      <summary class="flex min-h-[2.1rem] list-none items-center gap-2 rounded-[inherit] px-[0.6rem] py-[0.35rem] [&:hover]:bg-hover">
        <StatusIcon size={15} aria-hidden="true" class={['flex-none', liveProgress && !awaitingApproval && 'activity-spinner']} />
        <span class="flex-none text-ink font-semibold" aria-live="polite">{status}</span>
        {active && preview && <span class="turn-progress-preview min-w-0 truncate">{preview}</span>}
        {timer}
        <ChevronRight size={15} aria-hidden="true" class="turn-progress-chevron ms-auto flex-none" />
      </summary>
      <ScrollArea class="max-h-72 border-t border-t-line" contentClass="px-[0.65rem] py-[0.55rem] wrap-anywhere">
        {plan && (
          <div class={[progressListClass, 'turn-progress-plan']}>
            <strong class="font-semibold text-ink">{t('activityPlan')}</strong>
            {plan.explanation && <p>{plan.explanation}</p>}
            <ol class={progressListClass}>
              {plan.steps.map((step, index) => (
                <li class="flex items-baseline gap-2" key={index}>
                  {indicator(!active && step.status === 'inProgress' ? 'interrupted' : step.status)}
                  <span>{step.step}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
        {items.length > 0 && (
          <ul class={progressListClass}>
            {items.map((item) => item.kind === 'summary' ? (
              <li key={item.id}>
                <strong class="font-semibold text-ink">{t('activitySummary')}</strong>
                {item.sections.filter(Boolean).map((text, index) => <p class="mt-1 whitespace-pre-wrap" key={index}>{text}</p>)}
              </li>
            ) : renderAction(item, active))}
          </ul>
        )}
      </ScrollArea>
    </details>
  )
}

export const TurnProgress = defineComponent({
  props: {
    turn: { type: Object as PropType<Turn>, required: true },
    awaitingApproval: Boolean,
    liveReady: Boolean,
  },
  setup(props) {
    const elapsed = ref(0)
    const seenAt = Date.now()
    watch(
      () => props.turn.status === 'inProgress',
      (active, _, onCleanup) => {
        if (!active) return
        const tick = () => {
          const started = props.turn.startedAt ?? seenAt
          elapsed.value = Math.max(0, Math.floor((Date.now() - started) / 1000))
        }
        tick()
        const timer = setInterval(tick, 1000)
        onCleanup(() => clearInterval(timer))
      },
      { immediate: true },
    )
    return () => renderProgress({
      turn: props.turn,
      elapsed: elapsed.value,
      awaitingApproval: props.awaitingApproval,
      liveReady: props.liveReady,
    })
  },
})
