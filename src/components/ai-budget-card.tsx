import { Alert, Card, LinkButton, Money, Row, SectionTitle, Tag } from "@/components/ui";
import { formatCycle } from "@/lib/format";
import { parseIdrDecimal } from "@/lib/money";
import type { AiBudgetAdvice } from "@/server/application/ai-budget";

export const budgetHoldMessage: Record<string, string> = {
  PRIOR_CYCLE_PENDING: "Selesaikan siklus lama sebelum mengikuti saran transfer.",
  BANK_FEE_PENDING: "Konfirmasi biaya bank yang masih menunggu. Biaya bank dibayar di luar budget AI.",
  BUDGET_EXHAUSTED: "Budget AI sudah habis tetapi masih ada tagihan menunggu. Periksa tagihan atau ubah alokasinya sebelum mengikuti saran transfer.",
  BALANCE_DISCREPANCY: "Ada selisih saldo BCA. Cocokkan saldo melalui halaman Akun sebelum mengikuti saran transfer.",
};

export function AiBudgetCard({ sourceName, destinationName, budget, transferNow, transferHref }: {
  sourceName: string; destinationName: string; budget: AiBudgetAdvice; transferNow: string; transferHref?: string;
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle>Budget AI · {sourceName}</SectionTitle>
        <Tag tone="info">{formatCycle(budget.cycleKey)}</Tag>
      </div>
      <dl className="mt-2">
        <Row label="Alokasi bulan ini"><Money value={budget.limit} /></Row>
        <Row label="Sudah dibayar untuk AI"><Money value={budget.spent} /></Row>
        <Row label="Sisa budget bulan ini"><Money value={budget.remaining} /></Row>
        <Row label="Cadangan AI bulan ini"><Money value={budget.currentHeld} /></Row>
        {parseIdrDecimal(budget.carryHeld) > 0n ? <Row label="Ditahan untuk tagihan bulan sebelumnya"><Money value={budget.carryHeld} /></Row> : null}
        {budget.reservingNext ? <Row label={`Cadangan AI ${formatCycle(budget.nextCycleKey)}`}><Money value={budget.nextHeld} /></Row> : null}
        <Row label="Total dana AI yang ditahan"><Money value={budget.held} /></Row>
        <Row label="Saldo pribadi di luar budget"><Money value={budget.available} /></Row>
        <Row label={`Saran transfer ke ${destinationName}`} emphasis><Money value={transferNow} /></Row>
      </dl>
      <p className="mt-3 text-sm text-muted">{budget.reservingNext
        ? `Saldo juga menyiapkan budget AI ${formatCycle(budget.nextCycleKey)}. Sisa bulan ini ikut mengisinya setelah tagihan bulan ini selesai.`
        : "Budget bulan ini dicadangkan dari saldo pribadi BCA, termasuk saldo yang dibawa dari bulan sebelumnya."}</p>
      {budget.blockedReason ? <div className="mt-3"><Alert tone="review">{budgetHoldMessage[budget.blockedReason]}</Alert></div> : null}
      {parseIdrDecimal(budget.shortfall) > 0n ? <p className="mt-3 text-sm text-review-fg">Saldo pribadi belum menutup alokasi AI. Kekurangan <Money value={budget.shortfall} />.</p> : null}
      {parseIdrDecimal(budget.overrun) > 0n ? <p className="mt-3 text-sm text-review-fg">Pembayaran AI melampaui budget bulan ini sebesar <Money value={budget.overrun} />.</p> : null}
      <p className="mt-3 text-xs text-muted">Pembayaran langganan mengurangi sisa budget. Saat pemasukan bulan ini dikonfirmasi atau pada hari terakhir bulan, saldo menyiapkan budget bulan berikutnya. Hanya kelebihan di luar cadangan yang disarankan ke {destinationName}. Biaya bank dan dana titipan terpisah.</p>
      {transferHref && parseIdrDecimal(transferNow) > 0n ? <div className="mt-3"><LinkButton href={transferHref} variant="primary">Catat transfer</LinkButton></div> : null}
    </Card>
  );
}
