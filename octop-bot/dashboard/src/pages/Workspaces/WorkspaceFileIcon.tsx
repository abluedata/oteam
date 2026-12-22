import {
  Braces,
  Coffee,
  FileCode2,
  FileCog,
  FileImage,
  FileMusic,
  FilePlay,
  FileText,
  FileType2,
  Hash,
  Presentation,
  Sheet,
  Terminal,
  Database,
  type LucideIcon,
} from "lucide-react";
import { getEditorLanguage } from "../Agent/Workspace/utils/editorLanguage";
import { getMediaKind } from "../Agent/Workspace/utils/mediaKind";
import { getDocKind } from "../Agent/Workspace/utils/docKind";
import styles from "./WorkspaceFileIcon.module.less";

const icons: Record<string, LucideIcon> = {
  java: Coffee,
  json: Braces,
  sql: Database,
  shell: Terminal,
  markdown: FileText,
  mdx: FileText,
  plaintext: FileText,
  yaml: FileCog,
  ini: FileCog,
  css: Hash,
  scss: Hash,
  less: Hash,
  image: FileImage,
  audio: FileMusic,
  video: FilePlay,
  excel: Sheet,
  pdf: FileType2,
  word: FileText,
  doc: FileText,
  pptx: Presentation,
  ppt: Presentation,
};

export default function WorkspaceFileIcon({
  path,
  size = 14,
}: {
  path: string;
  size?: number;
}) {
  const type =
    getMediaKind(path) ?? getDocKind(path) ?? getEditorLanguage(path);
  const Icon = icons[type] ?? FileCode2;
  return (
    <Icon
      aria-hidden="true"
      size={size}
      data-file-type={type}
      className={styles.icon}
    />
  );
}
