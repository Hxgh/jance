import { useMemo, useState } from "react";
import type { DiffFile } from "../core/bridge";

export const isTestFile = (path: string) => /(^|\/)(?:test|tests|__tests__)(\/|$)|(?:\.test|\.spec)\.[^/]+$/i.test(path);

export function useHideTestFiles(files: readonly DiffFile[]) {
  const [hideTestFiles, setHideTestFiles] = useState(false);
  const visibleFiles = useMemo(() => hideTestFiles ? files.filter(file => !isTestFile(file.path)) : files, [files, hideTestFiles]);
  return { hideTestFiles, setHideTestFiles, visibleFiles };
}

