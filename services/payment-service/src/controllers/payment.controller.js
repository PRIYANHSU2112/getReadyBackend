import { ApiResponse, HttpStatus, UnauthorizedError } from '@getready/errors';

function requireUserId(req) {
  const userId = req.user?.id || req.user?._id;
  if (!userId) throw new UnauthorizedError('Authentication required');
  return userId;
}

export class PaymentController {
  constructor(paymentService) {
    this.paymentService = paymentService;
  }

  createOrder = async (req, res) => {
    const userId = requireUserId(req);
    const { bookingId, subscriptionId, amount, currency, idempotencyKey, metadata } = req.body;
    const result = await this.paymentService.createOrder({
      bookingId,
      subscriptionId,
      amount,
      currency,
      idempotencyKey,
      metadata,
      userId,
    });
    return ApiResponse.success(res, result, 'Payment order created successfully', HttpStatus.CREATED);
  };

  verifyPayment = async (req, res) => {
    const userId = requireUserId(req);
    const { orderId, paymentId, signature } = req.body;
    const payment = await this.paymentService.verifyPayment({
      orderId,
      paymentId,
      signature,
      userId,
    });
    return ApiResponse.success(res, payment, 'Payment verified successfully');
  };

  handleWebhook = async (req, res) => {
    const signature = req.headers['x-razorpay-signature'];
    const result = await this.paymentService.processWebhook(req.body, signature, req.rawBody);
    return res.status(HttpStatus.OK).json(result);
  };

  refundPayment = async (req, res) => {
    const { id } = req.params;
    const result = await this.paymentService.refundPayment(id, req.body);
    return ApiResponse.success(res, result, 'Payment refunded successfully');
  };

  bookingRefund = async (req, res) => {
    const { bookingId, amount, reason } = req.body;
    const result = await this.paymentService.refundForBooking(bookingId, { amount, reason });
    return ApiResponse.success(res, result, 'Booking payment refunded');
  };

  getPayment = async (req, res) => {
    const { id } = req.params;
    const role = String(req.user?.role || '').toLowerCase();
    const payment = await this.paymentService.getPaymentById(id, {
      userId: req.user?.id || req.user?._id,
      isAdmin: role === 'admin' || role === 'super_admin',
    });
    return ApiResponse.success(res, payment, 'Payment retrieved successfully');
  };

  listPayments = async (req, res) => {
    const result = await this.paymentService.listPayments(req.query);
    return ApiResponse.paginated(
      res,
      result.items,
      {
        page: result.page,
        limit: result.limit,
        total: result.total,
        totalPages: result.totalPages,
        hasNext: result.page < result.totalPages,
        hasPrevious: result.page > 1,
      },
      'Payments fetched successfully',
    );
  };

  getKpis = async (req, res) => {
    const kpis = await this.paymentService.getKpis();
    return ApiResponse.success(res, kpis, 'Payment KPIs retrieved successfully');
  };

  createPayment = async (req, res) => {
    const payment = await this.paymentService.createPaymentManual(req.body);
    return ApiResponse.created(res, payment, 'Payment recorded successfully');
  };

  updatePayment = async (req, res) => {
    const { id } = req.params;
    const payment = await this.paymentService.updatePayment(id, req.body);
    return ApiResponse.success(res, payment, 'Payment updated successfully');
  };

  deletePayment = async (req, res) => {
    const { id } = req.params;
    const result = await this.paymentService.deletePayment(id);
    return ApiResponse.success(res, result, 'Payment cancelled successfully');
  };
}
