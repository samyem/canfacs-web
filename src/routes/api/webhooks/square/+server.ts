import type { RequestHandler } from './$types';
import { json } from '@sveltejs/kit';
import { getDb, createDonation, getDonations } from '$lib/server/db';
import { NEPAL_FLOOD_RELIEF_CAMPAIGN } from '$lib/data/siteData';
import { sendDonationConfirmationEmail } from '$lib/server/email';
import { verifySquareWebhookSignature } from '$lib/server/auth';

/**
 * Square Webhook Endpoint
 * Receives payment.created and payment.updated events from Square
 * URL: https://canfacs.org/api/webhooks/square
 */
export const POST: RequestHandler = async ({ request, platform, url }) => {
	try {
		const signatureKey =
			platform?.env?.SQUARE_WEBHOOK_SIGNATURE_KEY ||
			(typeof process !== 'undefined' ? process.env?.SQUARE_WEBHOOK_SIGNATURE_KEY : '') ||
			'';

		if (!signatureKey) {
			console.error('[Square Webhook] SQUARE_WEBHOOK_SIGNATURE_KEY is not configured. Rejecting request.');
			return json({ error: 'Webhook signature verification is not configured.' }, { status: 503 });
		}

		const rawBody = await request.text();
		const signatureHeader = request.headers.get('x-square-hmacsha256-signature');
		const notificationUrl =
			platform?.env?.SQUARE_WEBHOOK_NOTIFICATION_URL ||
			(typeof process !== 'undefined' ? process.env?.SQUARE_WEBHOOK_NOTIFICATION_URL : '') ||
			url.href;

		const isSignatureValid = await verifySquareWebhookSignature({
			rawBody,
			signatureHeader,
			signatureKey,
			notificationUrl
		});

		if (!isSignatureValid) {
			console.warn('[Square Webhook] Invalid or missing HMAC signature.');
			return json({ error: 'Invalid webhook signature' }, { status: 401 });
		}

		let payload: any;
		try {
			payload = JSON.parse(rawBody);
		} catch {
			return json({ error: 'Invalid JSON payload' }, { status: 400 });
		}

		console.log('[Square Webhook Event]', payload.type, payload.event_id);

		// Handle payment creation / completion
		if (payload.type === 'payment.created' || payload.type === 'payment.updated') {
			const payment = payload.data?.object?.payment;
			if (!payment) {
				return json({ success: true, message: 'No payment object in event' });
			}

			const paymentId = payment.id;
			const status = payment.status; // 'COMPLETED', 'APPROVED', etc.
			const amountInCents = payment.amount_money?.amount || 0;
			const amountCAD = amountInCents / 100;
			const buyerEmail = payment.buyer_email_address || payment.billing_address?.email || '';
			const note = payment.note || '';
			const referenceId = payment.reference_id || '';
			const receiptUrl = payment.receipt_url || '';

			if (
				(note.startsWith('CANFACS ') && note.includes('Membership')) ||
				referenceId.startsWith('membership')
			) {
				console.log('[Square Webhook] Membership payment event received:', paymentId, status);
				return json({ success: true, received: true, category: 'membership' });
			}

			if (status === 'COMPLETED' && amountCAD > 0) {
				const db = getDb(platform);

				// Check if this payment is already recorded in the database
				const existing = await getDonations(db, NEPAL_FLOOD_RELIEF_CAMPAIGN.id);
				const isAlreadySaved = existing.some(
					(d) => d.id === `sq_${paymentId}` || d.id === paymentId || (d.message && d.message.includes(paymentId))
				);

				const donorName =
					payment.buyer_name ||
					(payment.billing_address
						? `${payment.billing_address.first_name || ''} ${payment.billing_address.last_name || ''}`.trim()
						: '') ||
					'Community Donor';

				if (!isAlreadySaved) {
					await createDonation(db, {
						id: `sq_${paymentId}`,
						donor_name: donorName,
						email: buyerEmail,
						amount: amountCAD,
						currency: 'CAD',
						message: note ? note.trim() : null,
						is_anonymous: false,
						campaign_id: NEPAL_FLOOD_RELIEF_CAMPAIGN.id
					});
				}

				// Send the Nepal Flood Relief confirmation receipt
				if (buyerEmail && buyerEmail.includes('@')) {
					await sendDonationConfirmationEmail(
						{
							to: buyerEmail,
							donorName,
							amountCAD,
							campaignName: NEPAL_FLOOD_RELIEF_CAMPAIGN.title,
							isOnlinePayment: true,
							paymentMethod: 'card',
							transactionId: paymentId,
							receiptUrl,
							message: note || undefined
						},
						platform?.env
					);
				}
			}
		}

		return json({ success: true, received: true });
	} catch (err: any) {
		console.error('[Square Webhook Error]', err);
		return json({ error: err.message || 'Webhook processing failed' }, { status: 500 });
	}
};
