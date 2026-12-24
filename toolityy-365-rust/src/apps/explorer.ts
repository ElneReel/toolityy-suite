export interface ExplorerController { open: (path: string) => void }
export interface ExplorerHelpers { showToast: (msg: string) => void; openFile: (path: string) => Promise<void> }

export async function mountExplorer(root: HTMLElement, _h: ExplorerHelpers): Promise<ExplorerController> {
  root.textContent = '';
  return { open: () => {} };
}
