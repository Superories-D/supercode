const messages: Record<string, [string, string]> = {
  "{count} 个文件": [
    "{count} files",
    "{count} 個のファイル"
  ],
  "不可变交付与封存版本": [
    "Immutable deliveries and sealed versions",
    "変更できない納品物と固定バージョン"
  ],
  "临时对象超过安全扫描数量": [
    "The temporary object count exceeds the scan limit",
    "一時オブジェクト数が安全な走査上限を超えています"
  ],
  "仅可移除已经隔离且可核对的对象": [
    "Only verified quarantined objects can be removed",
    "検証可能な隔離済みオブジェクトのみ削除できます"
  ],
  "先了解占用，再决定保留": [
    "Inspect storage before choosing what to retain",
    "使用量を確認してから保持内容を選ぶ"
  ],
  "刷新": [
    "Refresh",
    "更新"
  ],
  "原位置与隔离区同时存在内容，需要人工核对": [
    "Content exists in both the original location and quarantine. Manual review is required.",
    "元の場所と隔離領域の両方に内容があります。手動確認が必要です。"
  ],
  "原位置和隔离区均缺少已记录对象": [
    "The recorded object is missing from both locations",
    "記録されたオブジェクトがどちらの場所にもありません"
  ],
  "原位置已有新内容，必须先人工核对": [
    "New content exists at the original location. Review it first.",
    "元の場所に新しい内容があります。先に手動で確認してください。"
  ],
  "原位置已被占用，撤销不会覆盖现有内容": [
    "The original location is occupied. Undo will not overwrite its content.",
    "元の場所は使用中です。取り消しで既存の内容は上書きしません。"
  ],
  "原始文件已恢复，现有内容未被覆盖。": [
    "The original files were restored without overwriting existing content.",
    "既存の内容を上書きせずに元のファイルを復元しました。"
  ],
  "取消当前存储操作": [
    "Cancel storage operation",
    "現在のストレージ操作を中止"
  ],
  "受保护的内容": [
    "Protected content",
    "保護される内容"
  ],
  "只有再次明确确认永久移除后，才会释放这些文件占用的空间。": [
    "Disk space is released only after a separate explicit confirmation of permanent removal.",
    "別途明示的に完全削除を確認した後にのみ、ディスク容量が解放されます。"
  ],
  "可隔离的临时内容": [
    "Temporary content eligible for quarantine",
    "隔離可能な一時データ"
  ],
  "存储目录已重定向": [
    "The storage directory was redirected",
    "保存先ディレクトリがリダイレクトされています"
  ],
  "存在未解决问题，当前扫描不能执行回收": [
    "Unresolved issues prevent cleanup from this scan",
    "未解決の問題があるため、この走査結果から回収は実行できません"
  ],
  "完整内容指纹": [
    "Complete content digest",
    "内容全体のハッシュ"
  ],
  "对象已有持久引用，禁止回收": [
    "A durable record references this object; cleanup is blocked",
    "永続記録がこのオブジェクトを参照しているため回収できません"
  ],
  "对象已隔离，原始文件仍可撤销恢复。": [
    "Objects are quarantined. The original files can still be restored.",
    "オブジェクトを隔離しました。元のファイルは引き続き復元できます。"
  ],
  "对象最近发生变化，暂不允许回收": [
    "This object changed recently and cannot yet be cleaned up",
    "最近変更されたオブジェクトのため、まだ回収できません"
  ],
  "将永久移除 {count} 个已隔离文件，共 {bytes}。操作开始后无法撤销。": [
    "Permanently remove {count} quarantined files totaling {bytes}. Once started, this cannot be undone.",
    "隔離済みファイル {count} 個、合計 {bytes} を完全削除します。開始後は取り消せません。"
  ],
  "将移动 {objects} 个临时对象，共 {bytes}。隔离保留原始文件并支持撤销；此时不会释放磁盘空间。": [
    "Move {objects} temporary objects totaling {bytes}. Quarantine preserves the originals and supports undo; no disk space is released yet.",
    "一時オブジェクト {objects} 個、合計 {bytes} を移動します。隔離は元の内容を保持し、取り消せます。この段階では容量は解放されません。"
  ],
  "已开始永久移除的对象不能撤销": [
    "Permanent removal has started and cannot be undone",
    "完全削除を開始したオブジェクトは復元できません"
  ],
  "已恢复原位置": [
    "Restored to original location",
    "元の場所に復元済み"
  ],
  "已按核对清单完成永久移除。": [
    "Permanent removal completed using the verified inventory.",
    "検証済み一覧に従って完全削除を完了しました。"
  ],
  "已有导出回执引用": [
    "Referenced by an export receipt",
    "エクスポート記録が参照しています"
  ],
  "已有持久回执引用，包括失败或中断的操作": [
    "Referenced by a durable receipt, including failed or interrupted operations",
    "失敗や中断を含む操作の永続記録が参照しています"
  ],
  "已永久移除": [
    "Permanently removed",
    "完全削除済み"
  ],
  "已隔离，可撤销": [
    "Quarantined; undo available",
    "隔離済み・取り消し可能"
  ],
  "我确认永久移除此清单，并理解操作开始后不能撤销。": [
    "I confirm permanent removal of this inventory and understand it cannot be undone once started.",
    "この一覧の完全削除を確認し、開始後は取り消せないことを理解しました。"
  ],
  "所有者持久索引": [
    "Durable owner index",
    "所有元の永続索引"
  ],
  "所有者索引不是可核对的普通文件": [
    "The owner index is not a verifiable regular file",
    "所有元の索引が検証可能な通常ファイルではありません"
  ],
  "所有者索引在读取期间变化": [
    "The owner index changed while being read",
    "読み取り中に所有元の索引が変更されました"
  ],
  "扫描会列出可回收内容和保留理由。文件不会因扫描、刷新或应用重启而被自动移除。": [
    "Scanning lists cleanup candidates and retention reasons. Scanning, refreshing or restarting the app never automatically removes files.",
    "走査により回収候補と保持理由を表示します。走査、更新、アプリの再起動によってファイルが自動削除されることはありません。"
  ],
  "扫描可回收临时对象": [
    "Scan temporary cleanup candidates",
    "回収可能な一時オブジェクトを走査"
  ],
  "持久引用在扫描期间变化，请重新扫描": [
    "Durable references changed during scanning. Scan again.",
    "走査中に永続参照が変更されました。再走査してください。"
  ],
  "持久引用已经变化，请重新扫描": [
    "Durable references changed. Scan again.",
    "永続参照が変更されました。再走査してください。"
  ],
  "撤销隔离": [
    "Undo quarantine",
    "隔離を取り消す"
  ],
  "操作仅完成部分对象，可核对后撤销": [
    "Only part of the operation completed. Review the locations before undoing it.",
    "操作は一部のみ完了しました。場所を確認した上で取り消せます。"
  ],
  "操作已有持久回执，请核对实际状态。": [
    "A durable receipt exists. Check the recorded current state.",
    "永続記録があります。実際の状態を確認してください。"
  ],
  "无法完整核对所有者的存储": [
    "The storage owner could not be fully verified",
    "保存データの所有元を完全に検証できません"
  ],
  "无法读取": [
    "Unavailable",
    "読み取れません"
  ],
  "显示更多保留原因": [
    "Show more retention reasons",
    "保持理由をさらに表示"
  ],
  "显示更多回执": [
    "Show more receipts",
    "操作記録をさらに表示"
  ],
  "最近 24 小时内发生变化": [
    "Changed within the last 24 hours",
    "過去 24 時間以内に変更されました"
  ],
  "服务会重新核对持久引用和每个文件的完整指纹；出现变化时停止，不会删除未知文件。": [
    "The service rechecks durable references and every file's complete digest. It stops on changes and never deletes unknown files.",
    "永続参照と各ファイルの完全なハッシュを再検証します。変更があれば停止し、不明なファイルは削除しません。"
  ],
  "未识别的对象永久保留": [
    "Unrecognized objects are always retained",
    "不明なオブジェクトは常に保持します"
  ],
  "本地存储连续性": [
    "Local storage continuity",
    "ローカルデータの継続性"
  ],
  "本次扫描": [
    "Current scan",
    "今回の走査"
  ],
  "查看保留原因 ({count})": [
    "Inspect retention reasons ({count})",
    "保持理由を確認 ({count})"
  ],
  "核对临时文件的持久引用，先隔离、可撤销，再单独确认永久移除。": [
    "Verify durable references, quarantine with undo, then separately confirm permanent removal.",
    "永続参照を確認し、取り消し可能な隔離を実行した後、別途完全削除を確認します。"
  ],
  "核对实际位置": [
    "Verify actual locations",
    "実際の場所を確認"
  ],
  "核对永久移除": [
    "Review permanent removal",
    "完全削除の内容を確認"
  ],
  "核对隔离清单": [
    "Review quarantine inventory",
    "隔離する一覧を確認"
  ],
  "正在刷新存储回执…": [
    "Refreshing storage receipts…",
    "ストレージ操作記録を更新中…"
  ],
  "正在复核永久移除清单…": [
    "Verifying the removal inventory…",
    "完全削除の一覧を再確認中…"
  ],
  "正在复核选中内容…": [
    "Verifying selected content…",
    "選択した内容を再確認中…"
  ],
  "正在恢复原始文件位置…": [
    "Restoring original file locations…",
    "元のファイル位置を復元中…"
  ],
  "正在扫描真实文件与持久引用…": [
    "Scanning actual files and durable references…",
    "実際のファイルと永続参照を走査中…"
  ],
  "正在按清单永久移除…": [
    "Permanently removing verified files…",
    "検証済み一覧に従って完全削除中…"
  ],
  "正在撤销隔离": [
    "Undoing quarantine",
    "隔離を取り消し中"
  ],
  "正在核对回执和文件实际位置…": [
    "Reconciling receipts with actual file locations…",
    "操作記録と実際のファイル位置を照合中…"
  ],
  "正在核对本地文件，请等待当前操作完成。": [
    "Verifying local files. Wait for the current operation to finish.",
    "ローカルファイルを検証中です。現在の操作が完了するまでお待ちください。"
  ],
  "正在移动到可撤销隔离区…": [
    "Moving to reversible quarantine…",
    "取り消し可能な隔離領域に移動中…"
  ],
  "正在隔离": [
    "Quarantining",
    "隔離中"
  ],
  "此路径不属于可回收的临时存储": [
    "This path is not an eligible temporary storage location",
    "このパスは回収可能な一時保存領域ではありません"
  ],
  "每次最多确认 20 个对象。只有已识别且无引用的私有临时文件可隔离。": [
    "Confirm up to 20 objects at a time. Only recognized, unreferenced private temporary files can be quarantined.",
    "一度に 20 個まで確認できます。識別済みで参照のない専用一時ファイルのみ隔離できます。"
  ],
  "永久保留的业务记录与恢复证据": [
    "Permanently retained records and recovery evidence",
    "常に保持する業務記録と復旧証拠"
  ],
  "永久移除尚未完成，确认后可继续原操作": [
    "Permanent removal is incomplete. Confirm to continue the original operation.",
    "完全削除が未完了です。確認後に元の操作を続行できます。"
  ],
  "永久移除待完成": [
    "Permanent removal incomplete",
    "完全削除が未完了"
  ],
  "永久移除请求身份已用于其他内容": [
    "This removal request identity belongs to different content",
    "この完全削除リクエスト ID は別の内容に使用されています"
  ],
  "永久移除预览已过期或缺少明确确认": [
    "The removal preview expired or explicit confirmation is missing",
    "完全削除のプレビューが期限切れ、または明示的な確認がありません"
  ],
  "没有符合当前保留策略的可回收对象。": [
    "No objects qualify for cleanup under the current retention policy.",
    "現在の保持方針で回収可能なオブジェクトはありません。"
  ],
  "确认永久移除": [
    "Confirm permanent removal",
    "完全削除を確認"
  ],
  "确认隔离所选对象": [
    "Confirm quarantine",
    "選択したオブジェクトの隔離を確認"
  ],
  "磁盘可用空间": [
    "Available disk space",
    "ディスクの空き容量"
  ],
  "空间回收回执不存在": [
    "The storage cleanup receipt does not exist",
    "ストレージ回収の操作記録が存在しません"
  ],
  "空间回收回执保留数量已达到上限": [
    "The cleanup receipt retention limit has been reached",
    "回収操作記録の保持数が上限に達しました"
  ],
  "空间回收回执超过容量上限": [
    "Cleanup receipts exceed the storage limit",
    "回収操作記録が保存容量の上限を超えています"
  ],
  "空间回收回执身份不一致": [
    "Cleanup receipt identities are inconsistent",
    "回収操作記録の ID が一致しません"
  ],
  "空间回收清单指纹或路径无效": [
    "The cleanup inventory digest or path is invalid",
    "回収一覧のハッシュまたはパスが無効です"
  ],
  "空间回收索引无效": [
    "The cleanup index is invalid",
    "回収索引が無効です"
  ],
  "空间回收记录已变化，请刷新后确认": [
    "Cleanup records changed. Refresh and confirm again.",
    "回収記録が変更されました。更新して再確認してください。"
  ],
  "空间回收请求身份已用于其他内容": [
    "This cleanup request identity belongs to different content",
    "この回収リクエスト ID は別の内容に使用されています"
  ],
  "空间回收请求身份重复": [
    "Cleanup request identities are duplicated",
    "回収リクエスト ID が重複しています"
  ],
  "空间回收选择重复": [
    "The cleanup selection contains duplicates",
    "回収の選択に重複があります"
  ],
  "空间回收预览已过期或变化": [
    "The cleanup preview expired or changed",
    "回収プレビューが期限切れまたは変更済みです"
  ],
  "空间对象内容与确认清单不一致": [
    "Storage content differs from the reviewed inventory",
    "保存内容が確認した一覧と一致しません"
  ],
  "空间对象包含链接或特殊文件": [
    "The storage object contains links or special files",
    "保存オブジェクトにリンクまたは特殊ファイルが含まれています"
  ],
  "空间对象包含链接或目录重定向": [
    "The storage object contains links or directory redirections",
    "保存オブジェクトにリンクまたはディレクトリのリダイレクトがあります"
  ],
  "空间对象在扫描期间发生变化": [
    "The storage object changed during scanning",
    "走査中に保存オブジェクトが変更されました"
  ],
  "空间对象清单不完整或包含重复路径": [
    "The storage inventory is incomplete or contains duplicate paths",
    "保存一覧が不完全、またはパスが重複しています"
  ],
  "空间对象超出私有存储边界": [
    "The object is outside the private storage boundary",
    "オブジェクトが専用保存領域の境界外にあります"
  ],
  "空间对象超过安全扫描容量": [
    "The object exceeds the safe scan capacity",
    "オブジェクトが安全な走査容量を超えています"
  ],
  "空间扫描已过期、变化或存在未解决问题": [
    "The scan expired, changed, or has unresolved issues",
    "走査が期限切れ、変更済み、または未解決の問題があります"
  ],
  "空间操作已经结束": [
    "The storage operation has already ended",
    "ストレージ操作は既に終了しています"
  ],
  "空间管理与保留策略": [
    "Storage management and retention",
    "ストレージ管理と保持方針"
  ],
  "空间管理仅支持 Windows": [
    "Storage management is available only on Windows",
    "ストレージ管理は Windows のみ対応しています"
  ],
  "空间管理服务正在关闭": [
    "The storage management service is shutting down",
    "ストレージ管理サービスを終了中です"
  ],
  "空间管理目录已变化或被重定向": [
    "The storage management directory changed or was redirected",
    "ストレージ管理ディレクトリが変更またはリダイレクトされています"
  ],
  "缺少需要撤销的隔离对象": [
    "The quarantined object to restore is missing",
    "復元する隔離済みオブジェクトがありません"
  ],
  "请继续原撤销请求": [
    "Continue the original undo request",
    "元の取り消しリクエストを続行してください"
  ],
  "请继续原永久移除请求": [
    "Continue the original permanent removal request",
    "元の完全削除リクエストを続行してください"
  ],
  "请选择扫描中已核对的对象": [
    "Select objects verified by this scan",
    "今回の走査で検証したオブジェクトを選択してください"
  ],
  "还没有存储操作回执。扫描不会移动或删除任何文件。": [
    "There are no storage receipts yet. Scanning does not move or delete files.",
    "まだストレージ操作記録はありません。走査でファイルを移動・削除することはありません。"
  ],
  "隔离与恢复回执": [
    "Quarantine and restore receipts",
    "隔離と復元の操作記録"
  ],
  "隔离内容已变化，停止永久移除": [
    "Quarantined content changed. Permanent removal stopped.",
    "隔離内容が変更されました。完全削除を停止しました。"
  ],
  "隔离目标已存在，未覆盖": [
    "The quarantine destination exists and was not overwritten",
    "隔離先が既に存在するため、上書きしていません"
  ],
  "需要核对": [
    "Review required",
    "確認が必要"
  ],
  "项目、知识、运行、验收、迁移事务、交付版本和一致性修复证据始终保留。未知文件、链接以及最近 24 小时内变化的对象不进入回收清单。": [
    "Projects, knowledge, runs, acceptance, migration transactions, delivery versions and consistency repair evidence are always retained. Unknown files, links and objects changed within 24 hours are excluded from cleanup.",
    "プロジェクト、知識、実行、受け入れ、移行トランザクション、納品バージョン、一貫性修復証拠は常に保持します。不明なファイル、リンク、過去 24 時間以内に変更したオブジェクトは回収一覧に含めません。"
  ],
  "预览所选隔离内容": [
    "Preview selected quarantine",
    "選択した隔離内容をプレビュー"
  ],
  "预览有效至 {date}": [
    "Preview expires at {date}",
    "プレビューの有効期限: {date}"
  ],
  "预览永久移除": [
    "Preview permanent removal",
    "完全削除をプレビュー"
  ],
  "所有者索引缺失，未允许清理": [
    "The owner index is missing; cleanup is blocked",
    "所有元の索引がないため、回収はできません"
  ],
  "所有者索引无法核对，原数据已保留": [
    "The owner index could not be verified; original data is preserved",
    "所有元の索引を検証できないため、元のデータを保持しています"
  ],
  "无法检查存储归属": [
    "Storage ownership could not be inspected",
    "保存データの所有元を確認できません"
  ],
  "无法完整核对，未允许清理": [
    "Verification is incomplete; cleanup is blocked",
    "完全に検証できないため、回収はできません"
  ],
  "空间回收记录无法安全读取，原数据已保留": [
    "Cleanup records could not be safely read; original data is preserved",
    "回収記録を安全に読み取れないため、元のデータを保持しています"
  ]
};
export const windowsStorageEnglish: Record<string,string> = Object.fromEntries(Object.entries(messages).map(([key,value])=>[key,value[0]]));
export const windowsStorageJapanese: Record<string,string> = Object.fromEntries(Object.entries(messages).map(([key,value])=>[key,value[1]]));
