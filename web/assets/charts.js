import { formatClock, formatRate } from './format.js';

/**
 * A small dependency-free canvas chart for the real mihomo traffic samples.
 * It deliberately contains no generated or simulated data points.
 */
export class TrafficChart {
  constructor(canvas, tipElement) {
    this.canvas = canvas;
    this.tip = tipElement;
    this.context = canvas.getContext('2d');
    this.history = [];
    this.hover = null;
    this.frame = null;
    this.colors = { download: '#4f9eff', upload: '#ff8d52', grid: 'rgba(255,255,255,.065)', text: '#718090' };
    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(canvas);
    this.onPointerMove = (event) => {
      const bounds = canvas.getBoundingClientRect();
      this.hover = { x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      this.schedule();
    };
    this.onPointerLeave = () => {
      this.hover = null;
      if (this.tip) this.tip.hidden = true;
      this.schedule();
    };
    canvas.addEventListener('pointermove', this.onPointerMove);
    canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.resize();
  }

  destroy() {
    this.resizeObserver.disconnect();
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    if (this.frame) cancelAnimationFrame(this.frame);
    this.frame = null;
    if (this.tip) this.tip.hidden = true;
  }

  setData(snapshot) {
    this.history = Array.isArray(snapshot?.history) ? snapshot.history : [];
    const current = snapshot?.current;
    if (current && Number.isFinite(current.down)) {
      this.canvas.setAttribute('aria-label', `实时流量曲线：下载 ${formatRate(current.down)}，上传 ${formatRate(current.up)}`);
    }
    this.schedule();
  }

  schedule() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.draw();
    });
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(rect.width * ratio);
    const height = Math.round(rect.height * ratio);
    if (this.canvas.width !== width || this.canvas.height !== height) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
    this.width = rect.width;
    this.height = rect.height;
    this.schedule();
  }

  readColors() {
    const styles = getComputedStyle(this.canvas.parentElement || this.canvas);
    this.colors = {
        download: styles.getPropertyValue('--chart-download').trim() || '#4f9eff',
        upload: styles.getPropertyValue('--chart-upload').trim() || '#ff8d52',
        grid: styles.getPropertyValue('--chart-grid').trim() || 'rgba(255,255,255,.065)',
        text: styles.getPropertyValue('--chart-text').trim() || '#718090',
    };
  }

  draw() {
    if (this.width === undefined || this.height === undefined) return;
    this.readColors();
    const { context: ctx, width, height } = this;
    const ratio = this.canvas.width / width;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const pad = { top: 12, right: 8, bottom: 22, left: 8 };
    const chartWidth = Math.max(1, width - pad.left - pad.right);
    const chartHeight = Math.max(1, height - pad.top - pad.bottom);
    const points = this.history.slice(-90);
    const maxValue = Math.max(1024, ...points.map((point) => Math.max(point.down || 0, point.up || 0))) * 1.18;

    ctx.lineWidth = 1;
    ctx.font = '500 9px "Geist Mono Variable", "Noto Sans SC Variable", sans-serif';
    ctx.textBaseline = 'middle';
    for (let row = 0; row < 3; row += 1) {
      const y = pad.top + (chartHeight * row) / 2 + 0.5;
      ctx.strokeStyle = this.colors.grid;
      ctx.globalAlpha = row === 2 ? 0.85 : 0.52;
      ctx.beginPath();
      ctx.moveTo(pad.left, y);
      ctx.lineTo(width - pad.right, y);
      ctx.stroke();
      ctx.globalAlpha = 0.84;
      ctx.fillStyle = this.colors.text;
      ctx.textAlign = 'right';
      if (row < 2) ctx.fillText(formatRate(maxValue * (1 - row / 2)), width - pad.right - 2, y + 10);
    }
    ctx.globalAlpha = 1;

    if (points.length === 0) {
      ctx.fillStyle = this.colors.text;
      ctx.textAlign = 'center';
      ctx.font = '500 11px "Geist Mono Variable", "Noto Sans SC Variable", sans-serif';
      ctx.fillText('等待第一组流量采样…', width / 2, pad.top + chartHeight * 0.45);
      return;
    }

    const step = points.length > 1 ? chartWidth / (points.length - 1) : 0;
    const coords = (key) => points.map((point, index) => ({
      x: pad.left + (points.length === 1 ? chartWidth / 2 : index * step),
      y: pad.top + chartHeight - (Math.min(maxValue, Math.max(0, point[key] || 0)) / maxValue) * chartHeight,
      value: point[key] || 0,
      ts: point.ts,
    }));
    const series = [
      { key: 'down', color: this.colors.download, alpha: 0.105 },
      { key: 'up', color: this.colors.upload, alpha: 0.065 },
    ];

    for (const item of series) {
      const values = coords(item.key);
      const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + chartHeight);
      gradient.addColorStop(0, this.hexToRgba(item.color, item.alpha));
      gradient.addColorStop(1, this.hexToRgba(item.color, 0));
      this.tracePath(values);
      ctx.lineTo(values[values.length - 1].x, pad.top + chartHeight);
      ctx.lineTo(values[0].x, pad.top + chartHeight);
      ctx.closePath();
      ctx.fillStyle = gradient;
      ctx.fill();
    }
    for (const item of series) {
      const values = coords(item.key);
      this.tracePath(values);
      ctx.strokeStyle = item.color;
      ctx.lineWidth = 1.5;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
      const last = values[values.length - 1];
      ctx.beginPath();
      ctx.arc(last.x, last.y, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = item.color;
      ctx.fill();
    }

    ctx.fillStyle = this.colors.text;
    ctx.font = '500 9px "Geist Mono Variable", "Noto Sans SC Variable", sans-serif';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText('−90 s', pad.left, height - 3);
    ctx.textAlign = 'right';
    ctx.fillText('现在', width - pad.right, height - 3);

    if (this.hover && points.length > 0) {
      const index = points.length === 1 ? 0 : Math.round(((this.hover.x - pad.left) / chartWidth) * (points.length - 1));
      const clamped = Math.max(0, Math.min(points.length - 1, index));
      const selected = points[clamped];
      const x = pad.left + (points.length === 1 ? chartWidth / 2 : clamped * step);
      ctx.strokeStyle = this.colors.text;
      ctx.globalAlpha = 0.45;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x, pad.top);
      ctx.lineTo(x, pad.top + chartHeight);
      ctx.stroke();
      ctx.globalAlpha = 1;
      for (const item of series) {
        const y = pad.top + chartHeight - (Math.min(maxValue, Math.max(0, selected[item.key] || 0)) / maxValue) * chartHeight;
        ctx.beginPath();
        ctx.arc(x, y, 3, 0, Math.PI * 2);
      ctx.fillStyle = '#11161c';
        ctx.fill();
        ctx.strokeStyle = item.color;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      if (this.tip) {
        this.tip.hidden = false;
        this.tip.innerHTML = `<span class="tip-time">${formatClock(new Date(selected.ts))}</span><span><i class="dot dot-down"></i>${formatRate(selected.down)}</span><span><i class="dot dot-up"></i>${formatRate(selected.up)}</span>`;
        const tipWidth = 142;
        const left = Math.max(4, Math.min(width - tipWidth - 4, x - tipWidth / 2));
        this.tip.style.transform = `translate(${left}px, ${Math.max(0, pad.top - 4)}px)`;
      }
    }
  }

  tracePath(values) {
    const ctx = this.context;
    ctx.beginPath();
    if (values.length === 1) {
      ctx.moveTo(values[0].x, values[0].y);
      return;
    }
    ctx.moveTo(values[0].x, values[0].y);
    for (let index = 1; index < values.length - 1; index += 1) {
      const current = values[index];
      const next = values[index + 1];
      ctx.quadraticCurveTo(current.x, current.y, (current.x + next.x) / 2, (current.y + next.y) / 2);
    }
    const last = values[values.length - 1];
    ctx.lineTo(last.x, last.y);
  }

  hexToRgba(color, alpha) {
    if (color.startsWith('#') && (color.length === 7 || color.length === 4)) {
      const hex = color.length === 4 ? color.slice(1).split('').map((part) => part + part).join('') : color.slice(1);
      const integer = Number.parseInt(hex, 16);
      if (Number.isFinite(integer)) {
        return `rgba(${(integer >> 16) & 255}, ${(integer >> 8) & 255}, ${integer & 255}, ${alpha})`;
      }
    }
    return color;
  }
}
