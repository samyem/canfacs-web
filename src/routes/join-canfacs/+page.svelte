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
		membershipPlan?: 'life' | 'general' | string;
	};
	const formValues = $derived((form as { values?: FormValues } | null)?.values);

	let isSubmitting = $state(false);
	let membershipPlan = $state<'life' | 'general'>('general');
	let fullName = $state('');
	let email = $state('');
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
			if (formValues.membershipPlan === 'life' || formValues.membershipPlan === 'general') {
				membershipPlan = formValues.membershipPlan;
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

	function selectPlan(plan: 'life' | 'general') {
		membershipPlan = plan;
		paymentError = null;
	}

	async function handleFormSubmit(e: SubmitEvent) {
		e.preventDefault();
		paymentError = null;

		if (!fullName.trim() || !email.trim()) {
			paymentError = 'Please enter your Full Name and Email Address before completing payment.';
			return;
		}

		if (!data.square?.isConfigured || !squareCard) {
			paymentError =
				'Online card payment is not currently available in this environment. Please contact info@canfacs.org for assistance.';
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

	const selectedFeeCAD = $derived(
		membershipPlan === 'life' ? data.lifeFeeCAD : data.generalFeeCAD
	);
</script>

<svelte:head>
	<title>Join CANFACS Membership - {SITE_INFO.name}</title>
	{#if data.square?.sdkUrl}
		<script src={data.square.sdkUrl}></script>
	{/if}
</svelte:head>

<section class="min-h-[85vh] bg-slate-950 py-12 sm:py-16">
	<div class="mx-auto w-full max-w-5xl px-4 sm:px-6 space-y-10">
		<!-- Hero Heading -->
		<div class="text-center space-y-3">
			<span
				class="inline-block rounded-full border border-red-500/20 bg-red-500/10 px-3.5 py-1 text-xs font-bold tracking-wider text-red-400 uppercase"
			>
				Official Society Membership
			</span>
			<h1 class="text-3xl font-extrabold text-white sm:text-5xl tracking-tight">
				Join <span class="text-gradient-nepal">{SITE_INFO.name}</span>
			</h1>
			<p class="mx-auto max-w-2xl text-sm sm:text-base text-slate-400">
				Become a registered member of the Canada-Nepal Friendship &amp; Cultural Society. Choose the
				membership tier that best fits your journey and enjoy nationwide community benefits.
			</p>
		</div>

		<!-- Membership Benefits & Plans Comparison -->
		{#if !form?.success}
			<div class="space-y-6">
				<div class="text-center">
					<h2 class="text-xl sm:text-2xl font-extrabold text-white">Membership Benefits &amp; Plans</h2>
					<p class="text-xs sm:text-sm text-slate-400 mt-1">
						Select a plan below to apply and complete your membership checkout.
					</p>
				</div>

				<div class="grid grid-cols-1 md:grid-cols-2 gap-6">
					<!-- Life Membership Card -->
					<div
						role="button"
						tabindex="0"
						onclick={() => selectPlan('life')}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								selectPlan('life');
							}
						}}
						class="glass-card relative cursor-pointer rounded-3xl border p-6 sm:p-8 transition-all flex flex-col justify-between {membershipPlan === 'life'
							? 'border-amber-400 bg-gradient-to-b from-amber-950/40 via-slate-900/90 to-slate-950 ring-2 ring-amber-400/40 shadow-2xl shadow-amber-900/20'
							: 'border-slate-800 hover:border-slate-700 bg-slate-900/60'}"
					>
						<div class="space-y-5">
							<div class="flex items-start justify-between gap-3">
								<div>
									<span class="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 border border-amber-400/30 px-2.5 py-0.5 text-[11px] font-bold text-amber-300 uppercase tracking-wider">
										👑 Lifetime Tier
									</span>
									<h3 class="mt-2 text-2xl font-extrabold text-white">Life Membership</h3>
									<p class="text-xs text-slate-400 mt-1">
										One-time contribution with permanent membership status and leadership eligibility.
									</p>
								</div>
								<div class="text-right shrink-0">
									<div class="text-3xl font-black text-amber-300">${data.lifeFeeCAD}</div>
									<div class="text-[11px] font-semibold text-slate-400 uppercase">CAD One-Time</div>
								</div>
							</div>

							<div class="border-t border-slate-800/80 pt-4 space-y-2.5">
								<p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">
									Included Benefits
								</p>
								<ul class="space-y-2 text-sm text-slate-200">
									{#each data.sharedBenefits as benefit}
										<li class="flex items-start gap-2.5">
											<span class="mt-0.5 text-emerald-400 font-bold">✓</span>
											<span>{benefit}</span>
										</li>
									{/each}
									{#each data.lifeExclusiveBenefits as exclusive}
										<li class="flex items-start gap-2.5 rounded-xl bg-amber-500/10 border border-amber-500/25 px-3 py-2 text-amber-200 font-semibold">
											<span class="mt-0.5 text-amber-400">★</span>
											<span>{exclusive}</span>
										</li>
									{/each}
								</ul>
							</div>
						</div>

						<div class="mt-6 pt-4 border-t border-slate-800/70">
							<span
								class="block w-full text-center rounded-xl py-2.5 text-xs font-extrabold uppercase tracking-wider transition-colors {membershipPlan === 'life'
									? 'bg-amber-400 text-slate-950'
									: 'bg-slate-800 text-slate-300'}"
							>
								{membershipPlan === 'life' ? '✓ Selected: Life Membership ($100)' : 'Select Life Membership'}
							</span>
						</div>
					</div>

					<!-- General Membership Card -->
					<div
						role="button"
						tabindex="0"
						onclick={() => selectPlan('general')}
						onkeydown={(e) => {
							if (e.key === 'Enter' || e.key === ' ') {
								e.preventDefault();
								selectPlan('general');
							}
						}}
						class="glass-card relative cursor-pointer rounded-3xl border p-6 sm:p-8 transition-all flex flex-col justify-between {membershipPlan === 'general'
							? 'border-red-500 bg-gradient-to-b from-red-950/35 via-slate-900/90 to-slate-950 ring-2 ring-red-500/40 shadow-2xl shadow-red-900/20'
							: 'border-slate-800 hover:border-slate-700 bg-slate-900/60'}"
					>
						<div class="space-y-5">
							<div class="flex items-start justify-between gap-3">
								<div>
									<span class="inline-flex items-center gap-1.5 rounded-full bg-red-500/20 border border-red-400/30 px-2.5 py-0.5 text-[11px] font-bold text-red-300 uppercase tracking-wider">
										🔄 Annual Subscription
									</span>
									<h3 class="mt-2 text-2xl font-extrabold text-white">General Membership</h3>
									<p class="text-xs text-slate-400 mt-1">
										Annual subscription with card on file and automated renewal reminders.
									</p>
								</div>
								<div class="text-right shrink-0">
									<div class="text-3xl font-black text-white">${data.generalFeeCAD}</div>
									<div class="text-[11px] font-semibold text-slate-400 uppercase">CAD / Year</div>
								</div>
							</div>

							<div class="border-t border-slate-800/80 pt-4 space-y-2.5">
								<p class="text-[11px] font-bold uppercase tracking-wider text-slate-400">
									Included Benefits
								</p>
								<ul class="space-y-2 text-sm text-slate-200">
									{#each data.sharedBenefits as benefit}
										<li class="flex items-start gap-2.5">
											<span class="mt-0.5 text-emerald-400 font-bold">✓</span>
											<span>{benefit}</span>
										</li>
									{/each}
									<li class="flex items-start gap-2.5 text-xs text-slate-500 pt-1">
										<span>—</span>
										<span>BOD eligibility requires Life Membership</span>
									</li>
								</ul>
							</div>
						</div>

						<div class="mt-6 pt-4 border-t border-slate-800/70">
							<span
								class="block w-full text-center rounded-xl py-2.5 text-xs font-extrabold uppercase tracking-wider transition-colors {membershipPlan === 'general'
									? 'bg-red-600 text-white'
									: 'bg-slate-800 text-slate-300'}"
							>
								{membershipPlan === 'general'
									? '✓ Selected: General Membership ($10/yr)'
									: 'Select General Membership'}
							</span>
						</div>
					</div>
				</div>
			</div>
		{/if}

		<!-- Application & Checkout Card -->
		<div class="mx-auto w-full max-w-2xl">
			<div
				class="glass-card relative overflow-hidden rounded-3xl border border-slate-800 p-6 shadow-2xl sm:p-10"
			>
				<!-- Glow Accent -->
				<div
					class="pointer-events-none absolute -top-24 -right-24 h-48 w-48 rounded-full bg-red-600/20 blur-3xl"
				></div>

				{#if form?.success}
					<div
						class="animate-fade-in space-y-4 rounded-2xl border border-emerald-500/50 bg-emerald-950/80 p-6 text-center"
					>
						<div
							class="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/20 text-2xl font-bold text-emerald-400"
						>
							✓
						</div>
						<h3 class="text-xl font-bold text-emerald-300">Application &amp; Payment Confirmed!</h3>
						<p class="text-sm leading-relaxed text-slate-300">
							{form.message}
						</p>

						<div class="mx-auto max-w-md rounded-xl border border-emerald-800/70 bg-slate-950/80 p-4 text-left text-xs space-y-1.5">
							<div class="flex items-center justify-between">
								<span class="text-slate-400">Membership Plan</span>
								<span class="font-bold {form.membershipType === 'life' ? 'text-amber-300' : 'text-emerald-300'}">
									{form.membershipType === 'life' ? '👑 Life Membership' : '🔄 General Membership'}
								</span>
							</div>
							<div class="flex items-center justify-between">
								<span class="text-slate-400">Amount Paid</span>
								<span class="font-semibold text-white">
									${form.amountCAD}.00 CAD {form.membershipType === 'life' ? '(One-Time)' : '/ Year'}
								</span>
							</div>
							{#if form.cardLast4}
								<div class="flex items-center justify-between">
									<span class="text-slate-400">Card on File</span>
									<span class="text-slate-200">{form.cardBrand || 'Card'} •••• {form.cardLast4}</span>
								</div>
							{/if}
							{#if form.paymentId}
								<div class="flex items-center justify-between gap-2">
									<span class="text-slate-400">Transaction ID</span>
									<span class="font-mono text-slate-300 truncate">{form.paymentId}</span>
								</div>
							{/if}
							<div class="flex items-center justify-between">
								<span class="text-slate-400">Valid Until</span>
								<span class="text-slate-200">
									{form.membershipType === 'life'
										? 'Lifetime'
										: formatExpiryDate(form.membershipExpiresAt)}
								</span>
							</div>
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
					<div class="mb-6 flex items-center justify-between gap-3 border-b border-slate-800 pb-4">
						<div>
							<h2 class="text-xl font-extrabold text-white">Membership Application</h2>
							<p class="text-xs text-slate-400 mt-0.5">
								Selected: <strong class="text-white">{membershipPlan === 'life' ? `Life Membership ($${data.lifeFeeCAD} CAD)` : `General Membership ($${data.generalFeeCAD} CAD/yr)`}</strong>
							</p>
						</div>
						<span class="rounded-full bg-red-500/15 border border-red-500/30 px-3 py-1 text-xs font-bold text-red-300">
							${selectedFeeCAD} CAD
						</span>
					</div>

					{#if data.prefill?.notice === 'membership_required'}
						<div
							class="mb-6 flex items-start gap-3 rounded-xl border border-amber-500/40 bg-amber-950/60 p-4 text-xs sm:text-sm text-amber-200"
						>
							<span class="text-lg">🍁</span>
							<span>
								No CANFACS membership was found for your Google account. Select Life ($100) or
								General ($10/yr) membership and complete this form to join.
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
						<!-- Invisible Honeypot anti-bot trap -->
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

						<input type="hidden" name="_submission_start" value={data?.submissionToken || ''} />
						<input type="hidden" name="membershipPlan" value={membershipPlan} />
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

						<!-- Square Payment Box -->
						<div class="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
							<div class="flex items-center justify-between gap-2">
								<h3 class="text-sm font-bold uppercase tracking-wider text-white">
									Square Secure Checkout
								</h3>
								<span class="rounded-full bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
									${selectedFeeCAD} CAD {membershipPlan === 'life' ? 'One-Time' : '/ Year'}
								</span>
							</div>

							{#if data.square?.isConfigured}
								<div class="space-y-2">
									<div class="flex items-center justify-between text-xs text-slate-400">
										<span>Card Details</span>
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
									Online Square card payments are not configured in this environment. Please contact
									<a href="mailto:info@canfacs.org" class="underline font-semibold">info@canfacs.org</a>.
								</div>
							{/if}

							{#if membershipPlan === 'general'}
								<p class="text-[11px] leading-relaxed text-slate-400 border-t border-slate-800/80 pt-3">
									<strong class="text-slate-200">Annual Subscription Notice:</strong> Your card will
									be securely saved on file with Square and charged <strong>${data.generalFeeCAD} CAD</strong>
									today and annually thereafter. We will email you a reminder before renewal and alert
									you if your card is expiring. If a renewal cannot be completed, your membership will
									be placed <strong>On Hold</strong> until your card is updated.
								</p>
							{:else}
								<p class="text-[11px] leading-relaxed text-slate-400 border-t border-slate-800/80 pt-3">
									<strong class="text-amber-300">Life Membership:</strong> One-time payment of
									<strong>${data.lifeFeeCAD} CAD</strong>. No recurring charges, lifetime benefits,
									and Board of Directors (BOD) eligibility.
								</p>
							{/if}
						</div>

						<button
							type="submit"
							disabled={isSubmitting}
							class="w-full rounded-xl bg-gradient-to-r from-red-600 via-rose-600 to-red-700 py-4 text-base font-extrabold text-white shadow-xl shadow-red-600/30 transition-all duration-200 hover:from-red-500 hover:to-rose-500 disabled:opacity-50"
						>
							{#if isSubmitting}
								Processing Payment &amp; Application...
							{:else}
								{membershipPlan === 'life'
									? `Pay $${data.lifeFeeCAD} CAD (Life Membership) & Submit`
									: `Subscribe $${data.generalFeeCAD} CAD/yr (General Membership) & Submit`}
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
	</div>
</section>
