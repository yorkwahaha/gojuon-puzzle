import {BOARD_SIZES, fitSizeId} from './grid.js';
import {RANGE_ORDER, chartCells} from './kana.js';
import {MODE_BY_ID} from './modes.js';
import {withoutHomophones} from './review.js';

export function poolCount(chartId, listen) {
  const cells = chartCells(chartId);
  return (listen ? withoutHomophones(cells) : cells).length;
}

export function fittedSize(chartId, listen, sizeId) {
  return fitSizeId(sizeId, poolCount(chartId, listen));
}

export function normalizeLesson(raw) {
  if (!raw || typeof raw.puzzleId !== 'string') return null;
  const puzzleId = raw.puzzleId.split('/').pop();
  if (!puzzleId || puzzleId.length > 120 || /[\\\u0000-\u001f]/u.test(puzzleId)) return null;
  const chartId = RANGE_ORDER.includes(raw.chartId) ? raw.chartId : 'seion';
  const modeId = typeof raw.modeId === 'string' && Object.hasOwn(MODE_BY_ID, raw.modeId)
    ? raw.modeId : 'kata-hira';
  const sizeId = BOARD_SIZES.some((size) => size.id === raw.sizeId) ? raw.sizeId : '8x4';
  return {
    chartId,
    modeId,
    sizeId: fittedSize(chartId, MODE_BY_ID[modeId].listen, sizeId),
    shape: raw.shape === 'rect' ? 'rect' : 'jigsaw',
    puzzleId,
  };
}
