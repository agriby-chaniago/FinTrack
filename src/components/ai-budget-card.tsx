import { Alert, Card, LinkButton, Money, Row, SectionTitle, Tag } from "@/components/ui";
import { formatCycle } from "@/lib/format";
import { parseIdrDecimal } from "@/lib/money";
import type { AiBudgetAdvice } from "@/server/application/ai-budget";

export const budgetHoldMessage: Record<string, string> = {
  PRIOR_CYCLE_PENDING: "Selesaikan tagihan siklus lama sebelum budget ini diaktifkan untuk saran transfer.",
  BANK_FEE_PENDING: "Konfirmasi biaya bank yang masih menunggu. Biaya bank dibayar di luar budget AI.",
  BUDGET_EXHAUSTED: "Budget AI sudah habis tetapi masih ada tagihan menunggu. Periksa tagihan atau ubah alokasinya sebelum mengikuti saran transfer.",
  BALANCE_DISCREPANCY: "Ada selisih saldo BCA. Cocokkan saldo melalui halaman Akun sebelum mengikuti saran transfer.",
};

export function AiBudgetCard({ sourceName, budget, transferNow, transferHref }: {
  sourceName: string; budget: AiBudgetAdvice; transferNow: string; transferHref?: string;
}) {
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <SectionTitle>Budget AI · {sourceName}</SectionTitle>
        <Tag tone={budget.funded ? "info" : "neutral"}>{budget.funded ? formatCycle(budget.cycleKey) : "Menunggu income"}</Tag>
      </div>
      <dl className="mt-2">
        <Row label="Alokasi bulan ini"><Money value={budget.limit} /></Row>
        <Row label="Sudah dibayar untuk AI"><Money value={budget.spent} /></Row>
        <Row label="Sisa budget bulan ini"><Money value={budget.remaining} /></Row>
        {parseIdrDecimal(budget.carryHeld) > 0n ? <Row label="Ditahan untuk tagihan bulan sebelumnya"><Money value={budget.carryHeld} /></Row> : null}
        <Row label="Total dana AI yang ditahan"><Money value={budget.held} /></Row>
        <Row label="Saldo pribadi di luar budget"><Money value={budget.available} /></Row>
        <Row label="Saran transfer ke tabungan" emphasis><Money value={transferNow} /></Row>
      </dl>
      {!budget.funded ? <p className="mt-3 text-sm text-muted">Alokasi bulan ini menunggu pemasukan yang dikonfirmasi. Sisa bulan lalu tidak dipakai untuk mendanai budget baru.</p> : null}
      {budget.blockedReason ? <div className="mt-3"><Alert tone="review">{budgetHoldMessage[budget.blockedReason]}</Alert></div> : null}
      {parseIdrDecimal(budget.shortfall) > 0n ? <p className="mt-3 text-sm text-review-fg">Saldo pribadi belum menutup alokasi AI. Kekurangan <Money value={budget.shortfall} />.</p> : null}
      {parseIdrDecimal(budget.overrun) > 0n ? <p className="mt-3 text-sm text-review-fg">Pembayaran AI melampaui budget bulan ini sebesar <Money value={budget.overrun} />.</p> : null}
      <p className="mt-3 text-xs text-muted">Pembayaran langganan mengurangi sisa budget. Sisa yang tidak terpakai tersedia untuk ditabung setelah bulan berakhir dan tagihannya selesai. Biaya bank dan dana titipan terpisah.</p>
      {transferHref && parseIdrDecimal(transferNow) > 0n ? <div className="mt-3"><LinkButton href={transferHref} variant="primary">Catat transfer</LinkButton></div> : null}
    </Card>
  );
}
