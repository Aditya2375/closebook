# Ledgerworks, November 2026 (synthetic)

A generated month for a small trading business: one current account, sales invoices raised through the month, purchase bills received, and a vendor and customer master.

Files:

- `bank_statement.csv` — 236 lines with a running balance, narrations as the bank writes them
- `sales_invoices.csv`, `purchase_bills.csv` — 142 and 118 documents
- `vendor_master.csv`, `customer_master.csv` — names, GSTINs, UPI handles
- `ground_truth.json` — the expected outcome for every bank line, used only by the benchmark

The generator plants the cases that break naive matching: part payments that only settle a document together, one transfer covering three bills, a bill paid twice, short payments with a deduction, advances with no invoice yet, a payee outside the master, a payee whose name is one word away from a real vendor, a bounced cheque, and the ordinary bank charges that need a ledger line but no document.

Regenerate with `npm run generate`. The seed is fixed, so the output is identical every time.
