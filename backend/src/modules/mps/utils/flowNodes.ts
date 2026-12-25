/** Node kinds of a Production Flow board (shared by MPS, DPS and Product Spec). */
export function isItemNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return code === 'ITEM' || code === 'PRODUCT' || n.nodeTypeId === 3002 || n.nodeTypeId === 3001;
}

export function isRmNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return (
    code === 'RM' ||
    code === 'RAW_MATERIAL' ||
    code === 'MATERIAL' ||
    n.nodeTypeId === 2002 ||
    n.nodeTypeId === 2001
  );
}

export function isProcessNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return (
    code === 'PROCESS' ||
    code === 'OPERATION' ||
    n.nodeTypeId === 1004 ||
    n.nodeTypeId === 1001
  );
}

export function isMachineNode(n: any): boolean {
  if (!n) return false;
  const code = (n.nodeType?.typeCode || n.data?.nodeTypeCode || '').toUpperCase();
  return (
    code === 'MACHINE' ||
    code === 'EQUIPMENT' ||
    n.nodeTypeId === 1003 ||
    n.nodeTypeId === 2004 ||
    n.name?.toLowerCase().includes('machine') ||
    n.name?.toLowerCase().includes('icut') ||
    n.name?.toLowerCase().includes('toridas')
  );
}
