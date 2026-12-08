export interface HourlySolarReading {
	start: string;
	enphaseKwh: number | null;
	teslaKwh: number | null;
}

interface ChartPoint {
	start: string;
	x: number;
	y: number;
	value: number;
}

export function buildSolarChart(hours: HourlySolarReading[]) {
	const values = hours.flatMap((hour) =>
		[hour.enphaseKwh, hour.teslaKwh].filter(
			(value): value is number => value !== null && Number.isFinite(value)
		)
	);
	if (values.length === 0) return null;

	const minimum = Math.min(0, ...values);
	const maximum = Math.max(0, ...values);
	const roughStep = (maximum - minimum || 1) / 4;
	const magnitude = 10 ** Math.floor(Math.log10(roughStep));
	const normalized = roughStep / magnitude;
	const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
	const minTick = Math.floor(minimum / step);
	const maxTick = Math.max(minTick + 1, Math.ceil(maximum / step));
	const min = minTick * step;
	const max = maxTick * step;
	const ticks = Array.from({ length: maxTick - minTick + 1 }, (_, index) => {
		const value = (maxTick - index) * step;
		return { value, y: ((max - value) / (max - min)) * 200 };
	});

	function series(field: 'enphaseKwh' | 'teslaKwh') {
		let path = '';
		let connected = false;
		const points: ChartPoint[] = [];
		hours.forEach((hour, index) => {
			const value = hour[field];
			if (value === null || !Number.isFinite(value)) {
				connected = false;
				return;
			}
			const x = ((index + 0.5) / hours.length) * 1000;
			const y = ((max - value) / (max - min)) * 200;
			path += `${connected ? ' L' : ' M'}${x.toFixed(2)} ${y.toFixed(2)}`;
			points.push({ start: hour.start, x, y, value });
			connected = true;
		});
		return { path: path.trim(), points };
	}

	return { ticks, enphase: series('enphaseKwh'), tesla: series('teslaKwh') };
}
