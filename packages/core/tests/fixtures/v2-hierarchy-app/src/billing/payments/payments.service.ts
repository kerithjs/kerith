import { Service } from '@kerith/core'
import { InvoiceService } from '@modules/invoices'

Service('PaymentService', { module: 'payments' })

export class PaymentService {
  readonly invoiceService?: InvoiceService;
  // Payments business logic
}
