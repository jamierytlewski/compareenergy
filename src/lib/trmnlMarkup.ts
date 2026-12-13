export type TrmnlViewMode = 'powerwall' | 'solar_compare' | 'savings';

export interface TrmnlMarkupSet {
	markup: string;
	markup_half_horizontal: string;
	markup_half_vertical: string;
	markup_quadrant: string;
}

export interface PowerwallViewData {
	solarProducedKwh: number;
	batteryPct: number;
	energyUsedKwh: number;
	gridImportedKwh: number;
	gridExportedKwh: number;
}

export interface SolarCompareViewData {
	todayEnphaseKwh: number;
	todayTeslaKwh: number;
	sevenDayEnphaseKwh: number;
	sevenDayTeslaKwh: number;
	variancePct: number;
}

export interface SavingsViewData {
	totalSaved: number;
	percentPaidOff: number;
	averageMonthlySavings: number;
	latestAvoidedCost: number;
	latestExportCredit: number;
	estimatedBreakEvenDate: string;
}

const COMPARE_ENERGY_ICON_DATA_URI =
	'data:image/svg+xml,' +
	encodeURIComponent(
		'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>'
	);

export function normalizeViewMode(mode?: string | null): TrmnlViewMode {
	if (mode === 'solar_compare' || mode === 'savings') {
		return mode;
	}
	return 'powerwall';
}

export function escapeHtml(input: string): string {
	return input
		.replaceAll('&', '&amp;')
		.replaceAll('<', '&lt;')
		.replaceAll('>', '&gt;')
		.replaceAll('"', '&quot;')
		.replaceAll("'", '&#39;')
		.replaceAll('{', '&#123;')
		.replaceAll('}', '&#125;');
}

function finiteOrZero(value: number): number {
	return Number.isFinite(value) ? value : 0;
}

function clampPct(value: number): number {
	if (!Number.isFinite(value)) return 0;
	return Math.min(100, Math.max(0, value));
}

function formatKwh(value: number): string {
	return Number.isFinite(value) ? value.toFixed(1) : '0.0';
}

function titleBar(title: string, instanceLabel: string): string {
	return `<div class="title_bar">
  <img class="image" src="${COMPARE_ENERGY_ICON_DATA_URI}" alt="" />
  <span class="title">${escapeHtml(title)}</span>
  <span class="instance">${escapeHtml(instanceLabel)}</span>
</div>`;
}

function svgIcon(size: number, paths: string): string {
	return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0">${paths}</svg>`;
}

const sunIcon = (size: number) =>
	svgIcon(
		size,
		'<circle cx="12" cy="12" r="4" /><path d="M12 2v2" /><path d="M12 20v2" /><path d="m4.93 4.93 1.41 1.41" /><path d="m17.66 17.66 1.41 1.41" /><path d="M2 12h2" /><path d="M20 12h2" /><path d="m6.34 17.66-1.41 1.41" /><path d="m19.07 4.93-1.41 1.41" />'
	);

const batteryIcon = (size: number) =>
	svgIcon(
		size,
		'<rect width="14" height="20" x="5" y="2" rx="2" ry="2" /><path d="M12.667 8 10 12h4l-2.667 4" />'
	);

const homeIcon = (size: number) =>
	svgIcon(
		size,
		'<path d="M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8" /><path d="M3 10a2 2 0 0 1 .709-1.528l7-5.999a2 2 0 0 1 2.582 0l7 5.999A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />'
	);

const gridIcon = (size: number) =>
	svgIcon(
		size,
		'<path d="M12 2v20" /><path d="M2 5h20" /><path d="M3 3v2" /><path d="M7 3v2" /><path d="M17 3v2" /><path d="M21 3v2" /><path d="m19 5-7 7-7-7" />'
	);

const exportIcon = (size: number) =>
	svgIcon(size, '<path d="M12 19V5" /><path d="m5 12 7-7 7 7" /><path d="M4 21h16" />');

const compareIcon = (size: number) =>
	svgIcon(
		size,
		'<path d="M8 3v18" /><path d="M16 3v18" /><path d="M3 8h5" /><path d="M3 16h5" /><path d="M16 12h5" /><path d="M12 3v18" />'
	);

const savingsIcon = (size: number) =>
	svgIcon(
		size,
		'<path d="M12 2v20" /><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6" />'
	);

function progressBar(pct: number, size: 'base' | 'small' | 'xsmall' = 'base'): string {
	const width = clampPct(pct).toFixed(1);
	return `<div class="progress-bar progress-bar--${size} w--full"><div class="track"><div class="fill" style="width: ${width}%"></div></div></div>`;
}

function metricHeader(icon: string, label: string, small = false, badgeHtml = ''): string {
	const labelCls = small ? 'label label--small' : 'label';
	const left = `<div class="flex flex--row flex--left flex--center-y gap--xsmall">${icon}<span class="${labelCls}">${label}</span></div>`;
	if (!badgeHtml) return left;
	return `<div class="flex flex--row flex--between flex--center-y w--full gap--xsmall">${left}${badgeHtml}</div>`;
}

function valueWithUnit(value: string, unit: string, valueCls: string, labelCls = 'label'): string {
	return `<div class="flex flex--row flex--left flex--bottom gap--xsmall"><span class="value ${valueCls} value--tnums">${value}</span><span class="${labelCls}" style="padding-bottom: 4px">${unit}</span></div>`;
}

export function renderPowerwallMarkup(
	data: PowerwallViewData,
	instanceLabel: string
): TrmnlMarkupSet {
	const bar = titleBar('Powerwall', instanceLabel);
	const produced = formatKwh(data.solarProducedKwh);
	const batteryClamped = clampPct(data.batteryPct);
	const battery = batteryClamped.toFixed(1);
	const used = formatKwh(data.energyUsedKwh);
	const imported = formatKwh(data.gridImportedKwh);
	const exported = formatKwh(data.gridExportedKwh);

	const selfPoweredPct =
		data.energyUsedKwh > 0
			? clampPct(((data.energyUsedKwh - data.gridImportedKwh) / data.energyUsedKwh) * 100)
			: 0;
	const solarCoveragePct =
		data.energyUsedKwh > 0 ? clampPct((data.solarProducedKwh / data.energyUsedKwh) * 100) : 0;

	const batteryState =
		batteryClamped >= 80
			? { text: 'CHARGED', cls: 'label--inverted' }
			: batteryClamped <= 20
				? { text: 'LOW', cls: 'label--inverted' }
				: { text: 'RESERVE', cls: 'label--outline' };

	const netGridKwh = finiteOrZero(data.gridImportedKwh) - finiteOrZero(data.gridExportedKwh);
	const netLabel =
		netGridKwh >= 0 ? `NET +${netGridKwh.toFixed(1)}` : `NET ${netGridKwh.toFixed(1)}`;

	const selfPoweredBadge =
		data.energyUsedKwh > 0
			? `<span class="label label--small label--outline">${Math.round(selfPoweredPct)}% SELF-POWERED</span>`
			: '';
	const batteryBadge = `<span class="label label--small ${batteryState.cls}">${batteryState.text}</span>`;
	const netBadge = `<span class="label label--small label--gray">${netLabel}</span>`;

	const fullMarkup = `<div class="layout layout--col layout--stretch-cross gap--medium">
  <div class="flex flex--row flex--stretch-y gap--large w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between gap--small" style="flex: 1.35">
      ${metricHeader(sunIcon(20), 'SOLAR PRODUCED', false, selfPoweredBadge)}
      <div class="flex flex--row flex--left flex--bottom gap--xsmall">
        <span class="value value--xxlarge value--tnums">${produced}</span>
        <span class="label label--large" style="padding-bottom: 10px">kWh</span>
      </div>
      <div class="flex flex--col flex--left gap--xsmall w--full">
        <div class="flex flex--row flex--between flex--center-y w--full">
          <span class="label label--small">SOLAR / LOAD RATIO</span>
          <span class="label label--small">${Math.round(solarCoveragePct)}%</span>
        </div>
        ${progressBar(solarCoveragePct, 'xsmall')}
      </div>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--small" style="flex: 1">
      ${metricHeader(batteryIcon(20), 'POWERWALL', false, batteryBadge)}
      <span class="value value--xlarge value--tnums">${battery}%</span>
      <div class="flex flex--col flex--left gap--xsmall w--full">
        <div class="flex flex--row flex--between flex--center-y w--full">
          <span class="label label--small">STATE OF CHARGE</span>
          <span class="label label--small">${Math.round(batteryClamped)}%</span>
        </div>
        ${progressBar(batteryClamped, 'base')}
      </div>
    </div>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--medium w--full">
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      ${metricHeader(homeIcon(18), 'HOME LOAD', true)}
      ${valueWithUnit(used, 'kWh', 'value--large')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      ${metricHeader(gridIcon(18), 'GRID IMPORTED', true)}
      ${valueWithUnit(imported, 'kWh', 'value--large')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      ${metricHeader(exportIcon(18), 'GRID EXPORTED', true, netBadge)}
      ${valueWithUnit(exported, 'kWh', 'value--large')}
    </div>
  </div>
</div>${bar}`;

	const halfHorizontal = `<div class="layout layout--col layout--stretch">
  <div class="flex flex--row flex--stretch-y gap--medium w--full h--full">
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(sunIcon(18), 'PRODUCED', true)}
      ${valueWithUnit(produced, 'kWh', 'value--base', 'label label--small')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(batteryIcon(18), 'BATTERY', true, batteryBadge)}
      <span class="value value--base value--tnums">${battery}%</span>
      ${progressBar(batteryClamped, 'xsmall')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(homeIcon(18), 'HOME LOAD', true)}
      ${valueWithUnit(used, 'kWh', 'value--base', 'label label--small')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(gridIcon(18), 'GRID IN / OUT', true)}
      <div class="flex flex--col flex--left gap--xsmall w--full">
        <div class="flex flex--row flex--between flex--center-y w--full">
          <span class="label label--small">IN</span>
          <span class="value value--small value--tnums">${imported} kWh</span>
        </div>
        <div class="flex flex--row flex--between flex--center-y w--full">
          <span class="label label--small">OUT</span>
          <span class="value value--small value--tnums">${exported} kWh</span>
        </div>
      </div>
    </div>
  </div>
</div>${bar}`;

	const halfVertical = `<div class="layout layout--col layout--stretch-cross gap--medium">
  <div class="flex flex--col flex--left flex--between gap--xsmall w--full" style="flex: 1">
    ${metricHeader(sunIcon(20), 'SOLAR PRODUCED', false, selfPoweredBadge)}
    ${valueWithUnit(produced, 'kWh', 'value--xlarge')}
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--col flex--left flex--between gap--small w--full" style="flex: 1">
    ${metricHeader(batteryIcon(20), 'POWERWALL', false, batteryBadge)}
    <span class="value value--large value--tnums">${battery}%</span>
    ${progressBar(batteryClamped, 'small')}
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--medium w--full">
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      ${metricHeader(homeIcon(16), 'HOME LOAD', true)}
      ${valueWithUnit(used, 'kWh', 'value--base', 'label label--small')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      ${metricHeader(gridIcon(16), 'GRID IN / OUT', true)}
      <div class="flex flex--row flex--between flex--center-y w--full">
        <span class="label label--small">IN</span>
        <span class="value value--xsmall value--tnums">${imported} kWh</span>
      </div>
      <div class="flex flex--row flex--between flex--center-y w--full">
        <span class="label label--small">OUT</span>
        <span class="value value--xsmall value--tnums">${exported} kWh</span>
      </div>
    </div>
  </div>
</div>${bar}`;

	const quadrant = `<div class="layout layout--col layout--stretch-cross gap--small">
  <div class="flex flex--row flex--stretch-y gap--small w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      ${metricHeader(sunIcon(16), 'PRODUCED', true)}
      <span class="value value--small value--tnums">${produced} kWh</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      ${metricHeader(batteryIcon(16), 'BATTERY', true)}
      <span class="value value--small value--tnums">${battery}%</span>
      ${progressBar(batteryClamped, 'xsmall')}
    </div>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--small w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      ${metricHeader(homeIcon(16), 'USED', true)}
      <span class="value value--small value--tnums">${used} kWh</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      ${metricHeader(gridIcon(16), 'GRID', true)}
      <div class="flex flex--col flex--left gap--xsmall w--full">
        <div class="flex flex--row flex--between flex--center-y w--full">
          <span class="label label--small">IN</span>
          <span class="value value--xsmall value--tnums">${imported}</span>
        </div>
        <div class="flex flex--row flex--between flex--center-y w--full">
          <span class="label label--small">OUT</span>
          <span class="value value--xsmall value--tnums">${exported}</span>
        </div>
      </div>
    </div>
  </div>
</div>${bar}`;

	return {
		markup: fullMarkup,
		markup_half_horizontal: halfHorizontal,
		markup_half_vertical: halfVertical,
		markup_quadrant: quadrant
	};
}

export function renderSolarCompareMarkup(
	data: SolarCompareViewData,
	instanceLabel: string
): TrmnlMarkupSet {
	const bar = titleBar('Solar Compare', instanceLabel);
	const todayEnphase = formatKwh(data.todayEnphaseKwh);
	const todayTesla = formatKwh(data.todayTeslaKwh);
	const sevenEnphase = formatKwh(data.sevenDayEnphaseKwh);
	const sevenTesla = formatKwh(data.sevenDayTeslaKwh);
	const safeVariancePct = finiteOrZero(data.variancePct);
	const varianceSign = safeVariancePct > 0 ? '+' : '';
	const varianceStr = `${varianceSign}${safeVariancePct.toFixed(1)}%`;
	const varianceBadgeCls = Math.abs(safeVariancePct) >= 5 ? 'label--inverted' : 'label--outline';
	const varianceBadge = `<span class="label label--small ${varianceBadgeCls}">${varianceStr} DRIFT</span>`;

	const fullMarkup = `<div class="layout layout--col layout--stretch-cross gap--medium">
  <div class="flex flex--row flex--stretch-y gap--large w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between gap--small" style="flex: 1">
      ${metricHeader(sunIcon(20), 'ENPHASE TODAY', false, '<span class="label label--small label--outline">MICROINVERTERS</span>')}
      ${valueWithUnit(todayEnphase, 'kWh', 'value--xlarge', 'label label--large')}
      <span class="label label--small">AC production meter</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--small" style="flex: 1">
      ${metricHeader(compareIcon(20), 'TESLA TODAY', false, '<span class="label label--small label--outline">POWERWALL CT</span>')}
      ${valueWithUnit(todayTesla, 'kWh', 'value--xlarge', 'label label--large')}
      <span class="label label--small">Inverter CT telemetry</span>
    </div>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--medium w--full">
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">7-DAY ENPHASE</span>
      ${valueWithUnit(sevenEnphase, 'kWh', 'value--large')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">7-DAY TESLA</span>
      ${valueWithUnit(sevenTesla, 'kWh', 'value--large')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      ${metricHeader(compareIcon(16), '7-DAY VARIANCE', true, varianceBadge)}
      <span class="value value--large value--tnums">${varianceStr}</span>
    </div>
  </div>
</div>${bar}`;

	const halfHorizontal = `<div class="layout layout--col layout--stretch">
  <div class="flex flex--row flex--stretch-y gap--medium w--full h--full">
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(sunIcon(18), 'ENPHASE TODAY', true)}
      <span class="value value--base value--tnums">${todayEnphase} kWh</span>
      <span class="label label--small">7d: ${sevenEnphase} kWh</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(compareIcon(18), 'TESLA TODAY', true)}
      <span class="value value--base value--tnums">${todayTesla} kWh</span>
      <span class="label label--small">7d: ${sevenTesla} kWh</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(compareIcon(18), '7D VARIANCE', true, varianceBadge)}
      <span class="value value--base value--tnums">${varianceStr}</span>
      <span class="label label--small">Enphase vs Tesla</span>
    </div>
  </div>
</div>${bar}`;

	const halfVertical = `<div class="layout layout--col layout--stretch-cross gap--medium">
  <div class="flex flex--col flex--left flex--between gap--xsmall w--full" style="flex: 1">
    ${metricHeader(sunIcon(18), 'ENPHASE TODAY', true, '<span class="label label--small label--outline">MICROINVERTERS</span>')}
    <span class="value value--large value--tnums">${todayEnphase} kWh</span>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--col flex--left flex--between gap--xsmall w--full" style="flex: 1">
    ${metricHeader(compareIcon(18), 'TESLA TODAY', true, '<span class="label label--small label--outline">POWERWALL CT</span>')}
    <span class="value value--large value--tnums">${todayTesla} kWh</span>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--medium w--full">
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">7D TOTALS</span>
      <span class="value value--small value--tnums">${sevenEnphase} / ${sevenTesla} kWh</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 0.7">
      <span class="label label--small">VARIANCE</span>
      <span class="value value--small value--tnums">${varianceStr}</span>
    </div>
  </div>
</div>${bar}`;

	const quadrant = `<div class="layout layout--col layout--stretch-cross gap--small">
  <div class="flex flex--row flex--stretch-y gap--small w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">ENPHASE</span>
      <span class="value value--small value--tnums">${todayEnphase} kWh</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">TESLA CT</span>
      <span class="value value--small value--tnums">${todayTesla} kWh</span>
    </div>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--small w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">7D ENPHASE</span>
      <span class="value value--small value--tnums">${sevenEnphase} kWh</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">VARIANCE</span>
      <span class="value value--small value--tnums">${varianceStr}</span>
    </div>
  </div>
</div>${bar}`;

	return {
		markup: fullMarkup,
		markup_half_horizontal: halfHorizontal,
		markup_half_vertical: halfVertical,
		markup_quadrant: quadrant
	};
}

export function renderSavingsMarkup(data: SavingsViewData, instanceLabel: string): TrmnlMarkupSet {
	const bar = titleBar('Solar Payback', instanceLabel);
	const totalSaved = `$${finiteOrZero(data.totalSaved).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
	const paidOffClamped = clampPct(data.percentPaidOff);
	const paidOff = `${paidOffClamped.toFixed(1)}%`;
	const monthlyAvg = `$${finiteOrZero(data.averageMonthlySavings).toFixed(0)}/mo`;
	const avoided = `$${finiteOrZero(data.latestAvoidedCost).toFixed(0)}`;
	const exported = `$${finiteOrZero(data.latestExportCredit).toFixed(0)}`;
	const breakEven = escapeHtml(data.estimatedBreakEvenDate || 'Calculating');
	const breakEvenBadge = `<span class="label label--small label--outline">EST. ${breakEven}</span>`;

	const fullMarkup = `<div class="layout layout--col layout--stretch-cross gap--medium">
  <div class="flex flex--row flex--stretch-y gap--large w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between gap--small" style="flex: 1.25">
      ${metricHeader(savingsIcon(20), 'CUMULATIVE SAVINGS')}
      <span class="value value--xxlarge value--tnums">${totalSaved}</span>
      <span class="label label--small">Avoided utility charges + solar export credits</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--small" style="flex: 1">
      ${metricHeader(sunIcon(20), 'SYSTEM PAID OFF', false, breakEvenBadge)}
      <span class="value value--xlarge value--tnums">${paidOff}</span>
      <div class="flex flex--col flex--left gap--xsmall w--full">
        <div class="flex flex--row flex--between flex--center-y w--full">
          <span class="label label--small">PAYBACK PROGRESS</span>
          <span class="label label--small">${Math.round(paidOffClamped)}%</span>
        </div>
        ${progressBar(paidOffClamped, 'base')}
      </div>
    </div>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--medium w--full">
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">MONTHLY AVG</span>
      <span class="value value--large value--tnums">${monthlyAvg}</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">LATEST AVOIDED</span>
      <span class="value value--large value--tnums">${avoided}</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">EXPORT CREDIT</span>
      <span class="value value--large value--tnums">${exported}</span>
    </div>
  </div>
</div>${bar}`;

	const halfHorizontal = `<div class="layout layout--col layout--stretch">
  <div class="flex flex--row flex--stretch-y gap--medium w--full h--full">
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(savingsIcon(18), 'TOTAL SAVED', true)}
      <span class="value value--base value--tnums">${totalSaved}</span>
      <span class="label label--small">Est. ${breakEven}</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      ${metricHeader(sunIcon(18), 'PAID OFF', true)}
      <span class="value value--base value--tnums">${paidOff}</span>
      ${progressBar(paidOffClamped, 'xsmall')}
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between gap--xsmall" style="flex: 1">
      <span class="label label--small">MONTHLY AVG</span>
      <span class="value value--base value--tnums">${monthlyAvg}</span>
      <span class="label label--small">Latest: ${avoided} + ${exported}</span>
    </div>
  </div>
</div>${bar}`;

	const halfVertical = `<div class="layout layout--col layout--stretch-cross gap--medium">
  <div class="flex flex--col flex--left flex--between gap--xsmall w--full" style="flex: 1">
    ${metricHeader(savingsIcon(18), 'TOTAL SAVED', true, breakEvenBadge)}
    <span class="value value--xlarge value--tnums">${totalSaved}</span>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--col flex--left flex--between gap--small w--full" style="flex: 1">
    <span class="label label--small">PAID OFF</span>
    <span class="value value--large value--tnums">${paidOff}</span>
    ${progressBar(paidOffClamped, 'small')}
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--medium w--full">
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">MONTHLY AVG</span>
      <span class="value value--base value--tnums">${monthlyAvg}</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--top gap--xsmall" style="flex: 1">
      <span class="label label--small">LATEST BILL</span>
      <span class="value value--small value--tnums">${avoided} + ${exported}</span>
    </div>
  </div>
</div>${bar}`;

	const quadrant = `<div class="layout layout--col layout--stretch-cross gap--small">
  <div class="flex flex--row flex--stretch-y gap--small w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">TOTAL SAVED</span>
      <span class="value value--small value--tnums">${totalSaved}</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">PAID OFF</span>
      <span class="value value--small value--tnums">${paidOff}</span>
      ${progressBar(paidOffClamped, 'xsmall')}
    </div>
  </div>
  <div class="divider--h"></div>
  <div class="flex flex--row flex--stretch-y gap--small w--full" style="flex: 1">
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">MONTHLY AVG</span>
      <span class="value value--small value--tnums">${monthlyAvg}</span>
    </div>
    <div class="divider--v" style="align-self: stretch"></div>
    <div class="flex flex--col flex--left flex--between" style="flex: 1">
      <span class="label label--small">BREAK-EVEN</span>
      <span class="value value--xsmall value--tnums">${breakEven}</span>
    </div>
  </div>
</div>${bar}`;

	return {
		markup: fullMarkup,
		markup_half_horizontal: halfHorizontal,
		markup_half_vertical: halfVertical,
		markup_quadrant: quadrant
	};
}
