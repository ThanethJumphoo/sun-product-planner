import { pickFlowBoardForPart } from './flowBoardLookup';

describe('pickFlowBoardForPart', () => {
  const b = (name: string, updatedAt = '2026-01-01') => ({ name, updatedAt });

  it('prefers the exact "Master Production Flow - <part>" board', () => {
    const boards = [b('Master Production Flow'), b('BIL - BL'), b('Master Production Flow - BL')];
    expect(pickFlowBoardForPart(boards, 'BL')?.name).toBe('Master Production Flow - BL');
  });

  it('does not pick a board that only contains the part name inside another word', () => {
    const boards = [b('Master Production Flow - TABLE'), b('Sub - BL')];
    expect(pickFlowBoardForPart(boards, 'BL')?.name).toBe('Sub - BL');
  });

  it('ranks a whole segment match above a substring match and above the generic board', () => {
    const boards = [b('Master Production Flow'), b('TABLE'), b('BIL - BL - Toridas')];
    expect(pickFlowBoardForPart(boards, 'BL')?.name).toBe('BIL - BL - Toridas');
  });

  it('falls back to the generic board, newest first on ties', () => {
    const boards = [b('Master Production Flow', '2026-01-01'), b('Master Production Flow', '2026-05-01')];
    expect(pickFlowBoardForPart(boards, 'XYZ')?.updatedAt).toBe('2026-05-01');
    expect(pickFlowBoardForPart([b('Other')], 'XYZ')).toBeUndefined();
  });
});
