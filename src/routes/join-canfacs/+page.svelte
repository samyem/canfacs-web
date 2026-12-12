<script lang="ts">
	import { onMount, tick } from 'svelte';
	import { SITE_INFO } from '$lib/data/siteData';

	let { data, form } = $props();

	type FormValues = {
		fullName?: string;
		email?: string;
		phone?: string;
		profession?: string;
		city?: string;
		province?: string;
		bio?: string;
		paymentOption?: 'square' | 'honor_code' | string;
	};
	const formValues = $derived((form as { values?: FormValues } | null)?.values);

	let isSubmitting = $state(false);
	let paymentOption = $state<'square' | 'honor_code'>('square');
	let fullName = $state('');
	let email = $state('');
	let honorCode = $state('');
	let paymentError = $state<string | null>(null);

	// Square Web Payments SDK state
	let squareCard: any = null;
	let isSquareInitialized = $state(false);
	let squareInitError = $state<string | null>(null);
	let formElement = $state<HTMLFormElement | null>(null);
	let paymentTokenValue = $state('');

	$effect(() => {
		if (formValues) {
			fullName = formValues.fullName ?? fullName;
			email = formValues.email ?? email;
			if (formValues.paymentOption === 'honor_code' || formValues.paymentOption === 'square') {
				paymentOption = formValues.paymentOption;
			}
		} else if (data.prefill) {
			if (data.prefill.fullName && !fullName) {
				fullName = data.prefill.fullName;
			}
			if (data.prefill.email && !email) {
				email = data.prefill.email;
			}
		}
	});

	async function initSquare() {
		if (!data.square?.applicationId || !(window as any).Square) {
			return;
		}

		try {
			squareInitError = null;
			const payments = data.square.locationId
				? (window as any).Square.payments(data.square.applicationId, data.square.locationId)
				: (window as any).Square.payments(data.square.applicationId);

			await tick();
			const cardContainer = document.getElementById('membership-card-container');
			if (cardContainer && !squareCard) {
				const card = await payments.card();
				await card.attach('#membership-card-container');
				await card.configure({
					style: {
						input: {
							color: '#f8fafc',
							fontFamily: 'sans-serif',
							fontSize: '14px',
							backgroundColor: '#020617'
						},
						'input::placeholder': {
							color: '#64748b'
						},
						'.input-container': {
							borderColor: '#334155',
							borderWidth: '1px',
							borderRadius: '12px'
						},
						'.input-container.is-focus': {
							borderColor: '#ef4444'
						},
						'.input-container.is-error': {
							borderColor: '#f87171'
						}
					}
				});
				squareCard = card;
				isSquareInitialized = true;
			}
		} catch (err: any) {
			console.warn('Square card initialization error:', err);
			squareInitError = err?.message || 'Could not initialize Square card form.';
		}
	}

	onMount(() => {
		if (data.square?.isConfigured && !form?.success) {
			const checkSquareScript = setInterval(() => {
				if ((window as any).Square) {
					clearInterval(checkSquareScript);
					initSquare();
				}
			}, 200);

			return () => clearInterval(checkSquareScript);
		}
	});

	async function handleFormSubmit(e: SubmitEvent) {
		paymentError = null;

		if (paymentOption === 'honor_code') {
			if (!honorCode.trim()) {
				e.preventDefault();
				paymentError = 'Please enter your VIP Honor Code to waive the membership fee.';
				return;
			}
			isSubmitting = true;
			return;
		}

		// Square $10 CAD Annual Membership Payment
		e.preventDefault();

		if (!fullName.trim() || !email.trim()) {
			paymentError = 'Please enter your Full Name and Email Address before completing payment.';
			return;
		}

		if (!data.square?.isConfigured || !squareCard) {
			paymentError =
				'Online card payment is not currently available. If you have a VIP Honor Code, please select "VIP Member (Honor Code)" or contact info@canfacs.org.';
			return;
		}

		isSubmitting = true;
		try {
			const result = await squareCard.tokenize();
			if (result.status === 'OK') {
				paymentTokenValue = result.token;
				await tick();
				if (formElement) {
					formElement.submit();
				}
			} else {
				isSubmitting = false;
				const firstErr = result.errors?.[0];
				paymentError =
					firstErr?.message || 'Card verification failed. Please check your card details.';
			}
		} catch (err: any) {
			isSubmitting = false;
			paymentError = err?.message || 'Unable to process payment card.';
		}
	}

	function formatExpiryDate(iso: string | null | undefined): string {
		if (!iso) return '';
		try {
			return new Date(iso).toLocaleDateString('en-CA', {
				year: 'numeric',
				month: 'long',
				day: 'numeric'
			});
		} catch {
			return iso;
		}
	}
</script>

<svelte:head>
	<title>Join CANFACS Membership - {SITE_INFO.name}</title>
	{#if data.square?.sdkUrl}
		<script src={data.square.sdkUrl}></script>
	{/if}
</svelte:head>

<section class="flex min-h-[85vh] items-center justify-center bg-slate-950 py-12 sm:py-16">
	<div class="mx-auto w-full max-w-2xl px-4 sm:px-6">
		<div
			class="glass-card relative overflow-hidden rounded-3xl border border-slate-800 p-6 shadow-2xl sm:p-10"
		>
			<!-- Glow Accent -->
			<div
				class="pointer-events-none absolute -top-24 -right-24 h-48 w-48 rounded-full bg-red-600/20 blur-3xl"
			></div>

			<div class="mb-8 text-center">
				<span
					class="mb-3 inline-block rounded-full border border-red-500/20 bg-red-500/10 px-3 py-1 text-xs font-bold tracking-wider text-red-500 uppercase"
				>
					Official Membership • ${data.membershipFeeCAD} CAD / Year
				</span>
				<h1 class="text-3xl font-extrabold text-white sm:text-4xl">Join {SITE_INFO.name}</h1>
				<p class="mx-auto mt-2 max-w-md text-sm text-slate-400">
					Become a registered member of Canada-Nepal Friendship & Cultural Society to connect with
					members, participate in community discussions, and access member benefits nationwide.
				</p>
			</div>

			{#if form?.success}
				<div
					class="animate-fade-in space-y-4 rounded-2xl border border-emerald-500/50 bg-emerald-950/80 p-6 text-center"
				>
					<div
						class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/20 text-2xl font-bold text-emerald-400"
					>
						✓
					</div>
					<h3 class="text-xl font-bold text-emerald-300">Application Submitted!</h3>
					<p class="text-sm leading-relaxed text-slate-300">
						{form.message}
					</p>

					<div class="mx-auto max-w-md rounded-xl border border-emerald-800/70 bg-slate-950/80 p-4 text-left text-xs space-y-1.5">
						{#if form.membershipType === 'vip'}
							<div class="flex items-center justify-between">
								<span class="text-slate-400">Membership Tier</span>
								<span class="font-bold text-amber-300">⭐ VIP Member (Honor Code)</span>
							</div>
							<div class="flex items-center justify-between">
								<span class="text-slate-400">Annual Fee</span>
								<span class="font-semibold text-emerald-400">Waived ($0.00 CAD)</span>
							</div>
						{:else}
							<div class="flex items-center justify-between">
								<span class="text-slate-400">Membership Tier</span>
								<span class="font-bold text-emerald-300">Annual Member</span>
							</div>
							<div class="flex items-center justify-between">
								<span class="text-slate-400">Amount Paid</span>
								<span class="font-semibold text-white">${data.membershipFeeCAD}.00 CAD (Square)</span>
							</div>
							{#if form.paymentId}
								<div class="flex items-center justify-between gap-2">
									<span class="text-slate-400">Transaction ID</span>
									<span class="font-mono text-slate-300 truncate">{form.paymentId}</span>
								</div>
							{/if}
							{#if form.membershipExpiresAt}
								<div class="flex items-center justify-between">
									<span class="text-slate-400">Valid Until</span>
									<span class="text-slate-200">{formatExpiryDate(form.membershipExpiresAt)}</span>
								</div>
							{/if}
							{#if form.receiptUrl}
								<div class="pt-1 text-right">
									<a
										href={form.receiptUrl}
										target="_blank"
										rel="noopener noreferrer"
										class="font-semibold text-sky-400 hover:underline"
									>
										View Square Receipt →
									</a>
								</div>
							{/if}
						{/if}
					</div>

					<div
						class="flex justify-center gap-4 border-t border-emerald-900/60 pt-4 text-xs font-semibold"
					>
						<a
							href="/login"
							class="rounded-xl bg-emerald-600 px-5 py-2.5 text-white transition-colors hover:bg-emerald-500"
						>
							Go to Member Login
						</a>
						<a
							href="/"
							class="rounded-xl border border-slate-800 bg-slate-900 px-5 py-2.5 text-slate-300 transition-colors hover:text-white"
						>
							Return Home
						</a>
					</div>
				</div>
			{:else}
				{#if data.prefill?.notice === 'membership_required'}
					<div
						class="mb-6 flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-950/60 p-4 text-xs sm:text-sm text-amber-200"
					>
						<span class="text-lg">🍁</span>
						<span>
							No CANFACS membership was found for your Google account. Complete this form with the
							${data.membershipFeeCAD} CAD annual membership fee or a VIP Honor Code to join.
						</span>
					</div>
				{/if}

				{#if form?.error || paymentError}
					<div
						class="mb-6 flex items-center gap-3 rounded-xl border border-red-500/50 bg-red-950/80 p-4 text-sm text-red-300"
					>
						<span class="text-lg">⚠️</span>
						<span>{paymentError || form?.error}</span>
					</div>
				{/if}

				<form
					bind:this={formElement}
					method="POST"
					onsubmit={handleFormSubmit}
					class="space-y-5"
				>
					<!-- Invisible Honeypot anti-bot trap (bots auto-fill, human users cannot see) -->
					<div
						class="sr-only"
						aria-hidden="true"
						style="position: absolute; left: -9999px; opacity: 0; pointer-events: none; width: 0; height: 0; overflow: hidden;"
					>
						<label for="contact_preferred_website">Leave this field blank</label>
						<input
							type="text"
							id="contact_preferred_website"
							name="contact_preferred_website"
							tabindex="-1"
							autocomplete="off"
							value=""
						/>
					</div>

					<!-- Form rendering timestamp token for anti-bot timing verification -->
					<input type="hidden" name="_submission_start" value={data?.submissionToken || ''} />
					<input type="hidden" name="paymentOption" value={paymentOption} />
					<input type="hidden" name="payment_token" value={paymentTokenValue} />

					<div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
						<div>
							<label
								for="fullName"
								class="mb-2 block text-xs font-semibold tracking-wider text-slate-300 uppercase"
							>
								Full Name <span class="text-red-400">*</span>
							</label>
							<input
								id="fullName"
								name="fullName"
								type="text"
								required
								bind:value={fullName}
								placeholder="e.g. Mankajee Shrestha"
								class="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-white transition-colors focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none"
							/>
						</div>

						<div>
							<label
								for="email"
								class="mb-2 block text-xs font-semibold tracking-wider text-slate-300 uppercase"
							>
								Email Address <span class="text-red-400">*</span>
							</label>
							<input
								id="email"
								name="email"
								type="email"
								required
								bind:value={email}
								placeholder="name@example.com"
								class="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-white transition-colors focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none"
							/>
						</div>
					</div>

					<div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
						<div>
							<label
								for="phone"
								class="mb-2 block text-xs font-semibold tracking-wider text-slate-300 uppercase"
							>
								Phone Number
							</label>
							<input
								id="phone"
								name="phone"
								type="tel"
								value={formValues?.phone ?? ''}
								placeholder="(604) 555-0199"
								class="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-white transition-colors focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none"
							/>
						</div>

						<div>
							<label
								for="profession"
								class="mb-2 block text-xs font-semibold tracking-wider text-slate-300 uppercase"
							>
								Profession / Occupation
							</label>
							<input
								id="profession"
								name="profession"
								type="text"
								value={formValues?.profession ?? ''}
								placeholder="e.g. Engineer, Educator, Doctor"
								class="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-white transition-colors focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none"
							/>
						</div>
					</div>

					<div class="grid grid-cols-1 gap-5 sm:grid-cols-2">
						<div>
							<label
								for="city"
								class="mb-2 block text-xs font-semibold tracking-wider text-slate-300 uppercase"
							>
								City
							</label>
							<input
								id="city"
								name="city"
								type="text"
								value={formValues?.city ?? ''}
								placeholder="e.g. Vancouver / Toronto"
								class="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-white transition-colors focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none"
							/>
						</div>

						<div>
							<label
								for="province"
								class="mb-2 block text-xs font-semibold tracking-wider text-slate-300 uppercase"
							>
								Province / Region
							</label>
							<select
								id="province"
								name="province"
								value={formValues?.province ?? 'BC'}
								class="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-white transition-colors focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none"
							>
								<option value="BC">British Columbia (BC)</option>
								<option value="ON">Ontario (ON)</option>
								<option value="AB">Alberta (AB)</option>
								<option value="QC">Quebec (QC)</option>
								<option value="NS">Nova Scotia (NS)</option>
								<option value="NB">New Brunswick (NB)</option>
								<option value="MB">Manitoba (MB)</option>
								<option value="SK">Saskatchewan (SK)</option>
								<option value="PE">Prince Edward Island (PE)</option>
								<option value="NL">Newfoundland & Labrador (NL)</option>
								<option value="YT">Yukon (YT)</option>
								<option value="NT">Northwest Territories (NT)</option>
								<option value="NU">Nunavut (NU)</option>
							</select>
						</div>
					</div>

					<div>
						<label
							for="bio"
							class="mb-2 block text-xs font-semibold tracking-wider text-slate-300 uppercase"
						>
							Brief Bio / Interest in CANFACS
						</label>
						<textarea
							id="bio"
							name="bio"
							rows="3"
							value={formValues?.bio ?? ''}
							placeholder="Share a short background about yourself or why you would like to join CANFACS..."
							class="w-full rounded-xl border border-slate-800 bg-slate-900 px-4 py-3 text-sm text-white transition-colors focus:border-red-500 focus:ring-1 focus:ring-red-500 focus:outline-none"
						></textarea>
					</div>

					<!-- Membership Fee & Payment Section -->
					<div class="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
						<div class="flex items-center justify-between gap-2">
							<h2 class="text-sm font-bold uppercase tracking-wider text-white">
								Membership Fee & Payment
							</h2>
							<span class="rounded-full bg-red-500/15 border border-red-500/30 px-2.5 py-0.5 text-[11px] font-bold text-red-300">
								${data.membershipFeeCAD} CAD / Year
							</span>
						</div>

						<!-- Option Selector -->
						<div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
							<button
								type="button"
								onclick={() => {
									paymentOption = 'square';
									paymentError = null;
								}}
								class="rounded-xl border p-3.5 text-left transition-all {paymentOption === 'square'
									? 'border-red-500 bg-red-950/40 ring-1 ring-red-500/50'
									: 'border-slate-800 bg-slate-950/60 hover:border-slate-700'}"
							>
								<div class="flex items-center justify-between">
									<span class="text-sm font-bold text-white">💳 Annual Membership</span>
									<span class="text-xs font-extrabold text-emerald-400">${data.membershipFeeCAD} CAD/yr</span>
								</div>
								<p class="mt-1 text-xs text-slate-400">Pay securely by credit/debit card via Square.</p>
							</button>

							<button
								type="button"
								onclick={() => {
									paymentOption = 'honor_code';
									paymentError = null;
								}}
								class="rounded-xl border p-3.5 text-left transition-all {paymentOption === 'honor_code'
									? 'border-amber-500 bg-amber-950/30 ring-1 ring-amber-500/50'
									: 'border-slate-800 bg-slate-950/60 hover:border-slate-700'}"
							>
								<div class="flex items-center justify-between">
									<span class="text-sm font-bold text-white">⭐ VIP Honor Code</span>
									<span class="text-xs font-extrabold text-amber-400">Fee Waived</span>
								</div>
								<p class="mt-1 text-xs text-slate-400">Have a VIP Honor Code? Waive the $10 annual fee.</p>
							</button>
						</div>

						<!-- Square Card Container (kept mounted in DOM so toggling does not break iframe) -->
						<div class:hidden={paymentOption !== 'square'} class="space-y-3 pt-1">
							{#if data.square?.isConfigured}
								<div class="space-y-2">
									<div class="flex items-center justify-between text-xs text-slate-400">
										<span>Card Details (Square Secure Checkout)</span>
										{#if data.square.isSandbox}
											<span class="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">SANDBOX</span>
										{/if}
									</div>
									<div
										id="membership-card-container"
										class="min-h-[96px] rounded-xl border border-slate-800 bg-slate-950 p-3"
									></div>
									{#if !isSquareInitialized && !squareInitError}
										<p class="text-xs text-slate-500">Loading secure Square payment form...</p>
									{/if}
									{#if squareInitError}
										<p class="text-xs text-red-400">{squareInitError}</p>
									{/if}
								</div>
							{:else}
								<div class="rounded-xl border border-amber-500/30 bg-amber-950/40 p-3 text-xs text-amber-200">
									Online Square card payments are not configured in this environment. Please use a VIP Honor Code or contact
									<a href="mailto:info@canfacs.org" class="underline font-semibold">info@canfacs.org</a>.
								</div>
							{/if}
						</div>

						<!-- VIP Honor Code Input -->
						{#if paymentOption === 'honor_code'}
							<div class="space-y-2 pt-1">
								<label
									for="honorCode"
									class="block text-xs font-semibold tracking-wider text-amber-300 uppercase"
								>
									VIP Honor Code <span class="text-red-400">*</span>
								</label>
								<input
									id="honorCode"
									name="honorCode"
									type="text"
									bind:value={honorCode}
									autocomplete="off"
									placeholder="Enter your VIP Honor Code"
									class="w-full rounded-xl border border-amber-500/40 bg-slate-950 px-4 py-3 text-sm font-mono uppercase tracking-wider text-white transition-colors focus:border-amber-400 focus:ring-1 focus:ring-amber-400 focus:outline-none"
								/>
								<p class="text-[11px] text-slate-400">
									Honor Codes are issued to VIP, honorary, and invited CANFACS members.
								</p>
							</div>
						{/if}
					</div>

					<button
						type="submit"
						disabled={isSubmitting}
						class="w-full rounded-xl bg-gradient-to-r from-red-600 via-rose-600 to-red-700 py-4 text-base font-extrabold text-white shadow-xl shadow-red-600/30 transition-all duration-200 hover:from-red-500 hover:to-rose-500 disabled:opacity-50"
					>
						{#if isSubmitting}
							{paymentOption === 'square' ? 'Processing Payment & Application...' : 'Verifying & Submitting...'}
						{:else}
							{paymentOption === 'square'
								? `Pay $${data.membershipFeeCAD} CAD & Submit Application`
								: 'Verify Honor Code & Submit Application'}
						{/if}
					</button>
				</form>
			{/if}

			<div class="mt-8 border-t border-slate-800/80 pt-6 text-center text-xs text-slate-400">
				Already have an approved account?
				<a href="/login" class="ml-1 font-semibold text-red-400 hover:underline">Log in here</a>
			</div>
		</div>
	</div>
</section>
