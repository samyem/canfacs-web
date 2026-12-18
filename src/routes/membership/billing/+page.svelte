<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SITE_INFO } from '$lib/data/siteData';

	let { data, form } = $props();

	let isSubmitting = $state(false);
	let cardError = $state<string | null>(null);
	let squareCard: any = null;
	let isSquareInitialized = $state(false);
	let squareInitError = $state<string | null>(null);
	let formElement = $state<HTMLFormElement | null>(null);
	let paymentTokenValue = $state('');

	async function initSquare() {
		if (!data.square?.applicationId || !(window as any).Square) return;
		try {
			squareInitError = null;
			const payments = data.square.locationId
				? (window as any).Square.payments(data.square.applicationId, data.square.locationId)
				: (window as any).Square.payments(data.square.applicationId);

			await tick();
			const cardContainer = document.getElementById('billing-card-container');
			if (cardContainer && !squareCard) {
				const card = await payments.card();
				await card.attach('#billing-card-container');
				await card.configure({
					style: {
						input: {
							color: '#f8fafc',
							fontFamily: 'sans-serif',
							fontSize: '14px',
							backgroundColor: '#020617'
						},
						'input::placeholder': { color: '#64748b' },
						'.input-container': {
							borderColor: '#334155',
							borderWidth: '1px',
							borderRadius: '12px'
						},
						'.input-container.is-focus': { borderColor: '#ef4444' },
						'.input-container.is-error': { borderColor: '#f87171' }
					}
				});
				squareCard = card;
				isSquareInitialized = true;
			}
		} catch (err: any) {
			squareInitError = err?.message || 'Could not load Square card form.';
		}
	}

	onMount(() => {
		if (data.square?.isConfigured && data.member.membershipType !== 'life') {
			const timer = setInterval(() => {
				if ((window as any).Square) {
					clearInterval(timer);
					initSquare();
				}
			}, 200);
			return () => clearInterval(timer);
		}
	});

	async function handleCardSubmit(e: SubmitEvent) {
		e.preventDefault();
		cardError = null;

		if (!data.square?.isConfigured || !squareCard) {
			cardError = 'Square card form is not ready yet.';
			return;
		}

		isSubmitting = true;
		try {
			const result = await squareCard.tokenize();
			if (result.status === 'OK') {
				paymentTokenValue = result.token;
				await tick();
				formElement?.submit();
			} else {
				isSubmitting = false;
				cardError = result.errors?.[0]?.message || 'Card verification failed.';
			}
		} catch (err: any) {
			isSubmitting = false;
			cardError = err?.message || 'Unable to process card details.';
		}
	}

	function formatDate(iso: string | null | undefined): string {
		if (!iso) return '—';
		try {
			return new Date(iso).toLocaleDateString('en-CA', {
				year: 'numeric',
				month: 'short',
				day: 'numeric'
			});
		} catch {
			return iso;
		}
	}
</script>

<svelte:head>
	<title>Membership Billing - {SITE_INFO.name}</title>
	{#if data.square?.sdkUrl}
		<script src={data.square.sdkUrl}></script>
	{/if}
</svelte:head>

<section class="min-h-[85vh] bg-slate-950 py-12">
	<div class="mx-auto max-w-4xl px-4 sm:px-6 space-y-8">
		<div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-800 pb-6">
			<div>
				<span class="text-xs font-bold uppercase tracking-wider text-red-400">Member Portal</span>
				<h1 class="text-3xl font-extrabold text-white mt-1">Membership &amp; Billing</h1>
				<p class="text-sm text-slate-400 mt-1">
					Manage your CANFACS membership plan, saved Square card, and renewal history.
				</p>
			</div>
			<a
				href="/feed"
				class="self-start sm:self-auto px-4 py-2 rounded-xl bg-slate-900 border border-slate-800 text-xs font-semibold text-slate-300 hover:text-white"
			>
				← Back to Portal
			</a>
		</div>

		{#if form?.success}
			<div class="rounded-2xl border border-emerald-500/50 bg-emerald-950/70 p-4 text-sm text-emerald-300">
				✓ {form.message}
			</div>
		{/if}

		{#if form?.error || cardError}
			<div class="rounded-2xl border border-red-500/50 bg-red-950/70 p-4 text-sm text-red-300">
				⚠️ {cardError || form?.error}
			</div>
		{/if}

		<!-- Current Plan Summary -->
		<div class="glass-card rounded-3xl border border-slate-800 p-6 sm:p-8 space-y-6">
			<div class="flex flex-wrap items-center justify-between gap-4">
				<div>
					<p class="text-xs font-bold uppercase tracking-wider text-slate-400">Current Plan</p>
					<h2 class="text-2xl font-extrabold text-white mt-1">
						{data.member.membershipType === 'life'
							? `👑 Life Membership ($${data.lifeFeeCAD} CAD)`
							: `🔄 General Membership ($${data.generalFeeCAD} CAD / Year)`}
					</h2>
				</div>

				{#if data.member.membershipFeeStatus === 'on_hold'}
					<span class="px-3.5 py-1.5 rounded-full text-xs font-extrabold uppercase tracking-wider bg-red-500/20 text-red-300 border border-red-500/40">
						⏸️ On Hold — Action Required
					</span>
				{:else if data.member.membershipFeeStatus === 'paid'}
					<span class="px-3.5 py-1.5 rounded-full text-xs font-extrabold uppercase tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
						✅ Active
					</span>
				{:else}
					<span class="px-3.5 py-1.5 rounded-full text-xs font-extrabold uppercase tracking-wider bg-amber-500/20 text-amber-300 border border-amber-500/40">
						{data.member.membershipFeeStatus}
					</span>
				{/if}
			</div>

			<div class="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
				<div class="rounded-2xl bg-slate-900/70 border border-slate-800 p-4">
					<p class="text-slate-400 uppercase font-bold tracking-wider">Last Payment</p>
					<p class="text-sm font-semibold text-white mt-1">{formatDate(data.member.membershipPaidAt)}</p>
				</div>
				<div class="rounded-2xl bg-slate-900/70 border border-slate-800 p-4">
					<p class="text-slate-400 uppercase font-bold tracking-wider">Next Renewal / Expiry</p>
					<p class="text-sm font-semibold text-white mt-1">
						{data.member.membershipType === 'life' ? 'Lifetime (Never Expires)' : formatDate(data.member.membershipExpiresAt)}
					</p>
				</div>
				<div class="rounded-2xl bg-slate-900/70 border border-slate-800 p-4">
					<p class="text-slate-400 uppercase font-bold tracking-wider">Card on File</p>
					<p class="text-sm font-semibold text-white mt-1">
						{#if data.member.cardLast4}
							{data.member.cardBrand || 'Card'} •••• {data.member.cardLast4}
							{#if data.member.cardExpMonth && data.member.cardExpYear}
								<span class="text-slate-400 font-normal">
									(Exp {String(data.member.cardExpMonth).padStart(2, '0')}/{data.member.cardExpYear})
								</span>
							{/if}
						{:else}
							No card saved
						{/if}
					</p>
				</div>
			</div>
		</div>

		<!-- Update Card / Reactivate for General Members -->
		{#if data.member.membershipType !== 'life'}
			<div class="glass-card rounded-3xl border border-slate-800 p-6 sm:p-8 space-y-4">
				<h2 class="text-lg font-extrabold text-white">
					{data.member.membershipFeeStatus === 'on_hold'
						? `Update Card & Reactivate ($${data.generalFeeCAD} CAD)`
						: 'Update Card on File'}
				</h2>
				<p class="text-xs text-slate-400">
					{data.member.membershipFeeStatus === 'on_hold'
						? `Your membership is currently On Hold. Saving a new card will immediately charge $${data.generalFeeCAD} CAD for your annual renewal and restore your active status.`
						: 'Save a new credit or debit card with Square for future automatic annual renewals.'}
				</p>

				{#if data.square?.isConfigured}
					<form bind:this={formElement} method="POST" action="?/updateCard" onsubmit={handleCardSubmit} class="space-y-4">
						<input type="hidden" name="payment_token" value={paymentTokenValue} />
						<div id="billing-card-container" class="min-h-[96px] rounded-xl border border-slate-800 bg-slate-950 p-3"></div>
						{#if !isSquareInitialized && !squareInitError}
							<p class="text-xs text-slate-500">Loading secure Square payment form...</p>
						{/if}
						{#if squareInitError}
							<p class="text-xs text-red-400">{squareInitError}</p>
						{/if}

						<button
							type="submit"
							disabled={isSubmitting}
							class="px-6 py-3 rounded-xl font-bold text-sm text-white bg-gradient-to-r from-red-600 to-rose-600 hover:from-red-500 hover:to-rose-500 shadow-lg disabled:opacity-50"
						>
							{isSubmitting
								? 'Saving Card...'
								: data.member.membershipFeeStatus === 'on_hold'
									? `Save Card & Pay $${data.generalFeeCAD} CAD to Reactivate`
									: 'Save New Card on File'}
						</button>
					</form>
				{:else}
					<p class="text-xs text-amber-300">
						Square payments are not configured in this environment. Contact info@canfacs.org for assistance.
					</p>
				{/if}
			</div>
		{/if}

		<!-- Payment History -->
		<div class="glass-card rounded-3xl border border-slate-800 p-6 sm:p-8 space-y-4">
			<h2 class="text-lg font-extrabold text-white">Payment History</h2>
			{#if data.payments.length === 0}
				<p class="text-xs text-slate-400">No membership payment records found yet.</p>
			{:else}
				<div class="overflow-x-auto">
					<table class="w-full text-left text-xs text-slate-300">
						<thead class="border-b border-slate-800 text-[10px] uppercase text-slate-400">
							<tr>
								<th class="py-2.5 pr-4">Date</th>
								<th class="py-2.5 pr-4">Method</th>
								<th class="py-2.5 pr-4">Amount</th>
								<th class="py-2.5 pr-4">Status</th>
								<th class="py-2.5">Receipt</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-slate-800/70">
							{#each data.payments as p}
								<tr>
									<td class="py-3 pr-4">{formatDate(p.created_at)}</td>
									<td class="py-3 pr-4 font-mono">{p.payment_method}</td>
									<td class="py-3 pr-4 font-semibold text-white">${Number(p.amount).toFixed(2)} {p.currency}</td>
									<td class="py-3 pr-4">
										<span class="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase {p.status === 'completed' ? 'bg-emerald-500/20 text-emerald-300' : 'bg-red-500/20 text-red-300'}">
											{p.status}
										</span>
									</td>
									<td class="py-3">
										{#if p.receipt_url}
											<a href={p.receipt_url} target="_blank" rel="noopener noreferrer" class="text-sky-400 hover:underline">
												View →
											</a>
										{:else}
											—
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</div>
	</div>
</section>
