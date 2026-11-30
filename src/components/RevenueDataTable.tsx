import { formatNaira } from "@/lib/format-currency";

export function RevenueDataTable({ rows, label = "Daily revenue values" }: { rows: { date: string; amountMinor: number }[]; label?: string }) {
  return <details className="chart-data-details">
    <summary>{label}</summary>
    <div className="table-scroll"><table className="data-table chart-data-table"><thead><tr><th scope="col">Date</th><th scope="col">Paid revenue</th></tr></thead><tbody>
      {rows.map((row) => <tr key={row.date}><th scope="row">{new Date(`${row.date}T00:00:00.000Z`).toLocaleDateString("en-NG", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</th><td>{formatNaira(row.amountMinor)}</td></tr>)}
    </tbody></table></div>
  </details>;
}
