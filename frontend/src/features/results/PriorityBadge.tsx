import { Badge, type BadgeTone } from '@/components/ui';
import { PRIORITY_BARS, PRIORITY_WORD, type ActionPriority } from './summary';

const TONE: Readonly<Record<ActionPriority, BadgeTone>> = {
  high: 'danger',
  medium: 'warning',
  low: 'neutral',
};

/** Three small bars, one to three of them filled: priority as a shape, not only a colour. */
function Bars({ filled }: { readonly filled: number }) {
  return (
    <svg aria-hidden="true" focusable="false" width={12} height={12} viewBox="0 0 12 12">
      {[0, 1, 2].map((index) => (
        <rect
          key={index}
          x={index * 4.5}
          y={8 - index * 3.5}
          width={3}
          height={4 + index * 3.5}
          rx={0.5}
          fill="currentColor"
          opacity={index < filled ? 1 : 0.28}
        />
      ))}
    </svg>
  );
}

/** "High priority", "Medium priority" or "Low priority", with the bars beside the words. */
export function PriorityBadge({ priority }: { readonly priority: ActionPriority }) {
  return (
    <Badge tone={TONE[priority]} data-priority={priority}>
      <Bars filled={PRIORITY_BARS[priority]} />
      {PRIORITY_WORD[priority]}
    </Badge>
  );
}
