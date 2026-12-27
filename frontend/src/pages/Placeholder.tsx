import { Card } from '@/components/ui/card'

export function Placeholder({ title }: { title: string }) {
  return (
    <Card className="mx-auto max-w-3xl p-6 sm:p-9">
      <h1 className="text-2xl font-semibold">{title}</h1>
      <p className="mt-3 text-muted-foreground">Tính năng đang được phát triển.</p>
    </Card>
  )
}
