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
  completed: { icon: Check, label: 'activityDone' },
  failed: { icon: CircleX, label: 'activityFailed' },
  declined: { icon: CircleMinus, label: 'activityDeclined' },
  interrupted: { icon: CircleMinus, label: 'activityInterrupted' },
} as const

function indicator(status: keyof typeof indicators) {
  const { icon: Icon, label } = indicators[status]
  return (
    <span class={['activity-indicator', `activity-${status}`]}>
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
          <strong>{t('activityReadPaths')}</strong>
          <ul class="turn-progress-read-paths">
            {reads.paths.map((path) => <li key={path}><code>{path}</code></li>)}
          </ul>
          {remaining > 0 && <p>{t('activityMoreFiles', { count: remaining })}</p>}
        </>
      )}
      {details.cwd && (
        <dl class="turn-progress-command-directory">
          <dt>{t('approvalWorkingDirectory')}</dt>
          <dd><code>{details.cwd}</code></dd>
        </dl>
      )}
      {details.command && <pre><code>{details.command}</code></pre>}
      {details.truncated && <p>{t('activityCommandTruncated')}</p>}
    </>
  )
}

function renderAction(item: Exclude<ActivityItem, { kind: 'summary' }>, active: boolean) {
  const { details } = item
  const Row = details ? 'summary' : 'div'
  const row = (
    <Row class="turn-progress-action-row">
      {indicator(!active && item.status === 'inProgress' ? 'interrupted' : item.status)}
      <span>{actionText(item)}</span>
      {details && <ChevronRight size={13} aria-hidden="true" class="turn-progress-action-chevron" />}
    </Row>
  )
  return (
    <li key={item.id}>
      {details ? (
        <details class="turn-progress-action">
          {row}
          <div class="turn-progress-action-details">{renderActionDetails(details)}</div>
        </details>
      ) : row}
    </li>
  )
}

function renderProgress({ turn, elapsed, awaitingApproval, offline }: {
  turn: Turn
  elapsed: number
  awaitingApproval: boolean
  offline: boolean
}) {
  const active = turn.status === 'inProgress'
  const { items = [], plan } = turn.activity ?? {}
  const hasDetails = Boolean(items.length || plan?.steps.length || plan?.explanation)
  const status = active ? t(awaitingApproval ? 'activityAwaitingApproval' : offline ? 'reconnecting' : 'working') : t('activityLog')
  const latest = items.at(-1)
  const activeStep = plan?.steps.find((step) => step.status === 'inProgress')
  const preview = latest?.kind === 'summary'
    ? previewText(latest.sections.findLast(Boolean) ?? '')
    : latest ? actionText(latest) : activeStep?.step
  const StatusIcon = active
    ? awaitingApproval || offline ? Circle : LoaderCircle
    : ListChecks
  const timer = active && elapsed >= 5 && (
    <time class="turn-progress-elapsed" datetime={`PT${elapsed}S`}>
      {Math.floor(elapsed / 60)}:{String(elapsed % 60).padStart(2, '0')}
    </time>
  )

  if (!hasDetails) {
    return active ? (
      <p class="turn-progress-status">
        <StatusIcon size={15} aria-hidden="true" class={!awaitingApproval && !offline ? 'activity-spinner' : undefined} />
        <span role="status">{status}</span>
        {timer}
      </p>
    ) : null
  }

  return (
    <details class="turn-progress">
      <summary>
        <StatusIcon size={15} aria-hidden="true" class={active && !awaitingApproval && !offline ? 'activity-spinner' : undefined} />
        <span class="turn-progress-title" aria-live="polite">{status}</span>
        {active && preview && <span class="turn-progress-preview">{preview}</span>}
        {timer}
        <ChevronRight size={15} aria-hidden="true" class="turn-progress-chevron" />
      </summary>
      <ScrollArea class="turn-progress-scroll" contentClass="turn-progress-body">
        {plan && (
          <div class="turn-progress-plan">
            <strong>{t('activityPlan')}</strong>
            {plan.explanation && <p>{plan.explanation}</p>}
            <ol>
              {plan.steps.map((step, index) => (
                <li key={index}>
                  {indicator(!active && step.status === 'inProgress' ? 'interrupted' : step.status)}
                  <span>{step.step}</span>
                </li>
              ))}
            </ol>
          </div>
        )}
        {items.length > 0 && (
          <ul>
            {items.map((item) => item.kind === 'summary' ? (
              <li key={item.id} class="turn-progress-reasoning">
                <strong>{t('activitySummary')}</strong>
                {item.sections.filter(Boolean).map((text, index) => <p key={index}>{text}</p>)}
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
    offline: Boolean,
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
      offline: props.offline,
    })
  },
})
