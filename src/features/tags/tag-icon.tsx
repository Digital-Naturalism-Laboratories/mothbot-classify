import { CircleAlertIcon, StarIcon, TagIcon, UsersIcon, type LucideProps } from 'lucide-react'
import { tagKey } from '~/features/mothbox-next/tags-package'

/** The icon a tag is shown with: one per built-in tag, a plain tag for the project's own. */
export function TagGlyph(props: { name: string } & LucideProps) {
  const { name, ...rest } = props
  const key = tagKey(name)
  if (key === 'starred') return <StarIcon {...rest} />
  if (key === 'multiple creatures') return <UsersIcon {...rest} />
  if (key === 'needs attention') return <CircleAlertIcon {...rest} />
  return <TagIcon {...rest} />
}
