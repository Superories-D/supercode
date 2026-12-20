const entries: readonly (readonly [string, string, string])[] = [
  ["请先明确保存要求返工的比较结论", "First save an explicit comparison conclusion requesting rework", "最初に、再作業を求める比較結果を明示的に保存してください"],
  ["比较返工来源不属于所选目标运行或固定结论", "The rework comparison does not match the selected goal run or fixed conclusion", "再作業の比較元が、選択した目標実行または固定された判断と一致しません"],
  ["运行比较记录被其他写入改变，请重新启动后读取原记录", "Another writer changed the run comparison records. Restart and read the original records.", "別の書き込みによって実行比較の記録が変更されました。再起動して元の記録を読み取ってください"],
  ["项目起步方案与创建意图", "Project starting plans and creation intents", "プロジェクト開始計画と作成要求"],
  ["起步方案所属项目", "Project for the starting plan", "開始計画が属するプロジェクト"],
  ["起步方案创建的目标", "Goal created from the starting plan", "開始計画から作成された目標"],
  ["起步方案仍有需要核对的创建请求，请检查原始回执。", "A starting plan has a creation request to reconcile. Inspect its original receipt.", "開始計画に照合が必要な作成要求があります。元の保存結果を確認してください。"],
  ["项目迁移与恢复身份", "Project migration and restore identities", "プロジェクト移行と復元の ID"],
  ["已恢复的项目身份", "Restored project identity", "復元されたプロジェクト ID"],
  ["已恢复的目标草稿", "Restored goal draft", "復元された目標の下書き"],
  ["项目恢复仍有未发布的目标，请从原回执继续处理。", "A project restore still has unpublished goals. Continue from its original receipt.", "プロジェクト復元に未公開の目標が残っています。元の保存結果から続行してください。"],
  ["空间隔离与清理回执", "Storage quarantine and cleanup receipts", "保存領域の隔離と削除の記録"],
  ["空间管理存在待核对操作，请在原隔离回执中检查文件位置。", "A storage operation needs reconciliation. Inspect file locations in the original quarantine receipt.", "保存領域に照合待ちの操作があります。元の隔離記録でファイルの場所を確認してください。"],
  ["外部审阅意见与裁决", "External review feedback and decisions", "外部レビューの意見と判断"],
  ["反馈所属的固定审阅包", "Fixed review package for the feedback", "フィードバックが属する固定レビューパッケージ"],
  ["外部审阅对应的原运行", "Original run referenced by external review", "外部レビューが参照する元の実行"],
  ["裁决对应的原始反馈", "Original feedback for the decision", "判断の対象となった元のフィードバック"],
  [
    "运行比较记录无法校验，原文件已保留。",
    "Run comparison records could not be verified. The original file is preserved.",
    "実行比較の記録を検証できません。元のファイルは保持されています。"
  ],
  [
    "运行比较记录已达到容量上限，请导出历史并检查保留空间。",
    "Run comparison records reached their capacity. Export history and inspect retained storage.",
    "実行比較の記録が容量上限に達しました。履歴をエクスポートし、保存領域を確認してください。"
  ],
  [
    "运行的权威状态尚无法读取",
    "The authoritative run state cannot yet be read",
    "正式な実行状態をまだ読み取れません"
  ],
  [
    "请选择同一目标中两个确实存在的运行",
    "Choose two existing runs from the same goal",
    "同じ目標に実在する 2 つの実行を選択してください"
  ],
  [
    "目标名称",
    "Goal name",
    "目標名"
  ],
  [
    "目标说明",
    "Goal description",
    "目標の説明"
  ],
  [
    "明确排除",
    "Explicit exclusions",
    "明示的な対象外事項"
  ],
  [
    "执行目录",
    "Execution directory",
    "実行ディレクトリ"
  ],
  [
    "项目执行权限与设置",
    "Project execution access and settings",
    "プロジェクトの実行権限と設定"
  ],
  [
    "固定上下文与资料来源",
    "Fixed context and source material",
    "固定コンテキストと資料の出典"
  ],
  [
    "阶段顺序",
    "Stage order",
    "段階の順序"
  ],
  [
    "记录的运行结果与验收证据",
    "Recorded run results and acceptance evidence",
    "記録された実行結果と受け入れの根拠"
  ],
  [
    "本次运行比较内容过大，请使用各运行的证据明细逐项核对。",
    "This comparison is too large. Review the detailed evidence for each run separately.",
    "比較内容が大きすぎます。各実行の証拠詳細を個別に確認してください。"
  ],
  [
    "运行比较请求编号已用于其他内容",
    "This comparison request ID belongs to different content",
    "この比較要求 ID は別の内容で使用済みです"
  ],
  [
    "运行比较记录已变化，请刷新后重新确认。",
    "Run comparison records changed. Refresh and confirm again.",
    "実行比較の記録が変わりました。再読込して確認し直してください。"
  ],
  [
    "运行比较已过期，请重新比较。",
    "The run comparison expired. Compare the runs again.",
    "実行比較が期限切れです。再比較してください。"
  ],
  [
    "运行结果或审阅证据已变化，请重新比较后保存结论。",
    "Run results or review evidence changed. Compare again before saving a conclusion.",
    "実行結果またはレビューの根拠が変わりました。結論を保存する前に再比較してください。"
  ],
  [
    "运行比较结论不存在",
    "The run comparison conclusion does not exist",
    "実行比較の結論が存在しません"
  ],
  [
    "比较中的返工来源已无法核对",
    "The rework source in this comparison can no longer be verified",
    "この比較で参照した手直し元を確認できません"
  ],
  [
    "请选择两个不同的历史运行",
    "Choose two different historical runs",
    "異なる 2 つの過去の実行を選択してください"
  ],
  [
    "记录尚无法核对",
    "Records cannot yet be reconciled",
    "記録はまだ確認できません"
  ],
  [
    "一致性修复域配置无效",
    "Invalid consistency repair domain configuration",
    "整合性修復のデータ領域設定が無効です"
  ],
  [
    "一致性来源身份重复",
    "Duplicate consistency source identities",
    "整合性確認の情報源 ID が重複しています"
  ],
  [
    "一致性记录路径超出本机工作数据目录",
    "The record path is outside local work data",
    "記録のパスがこのコンピューターの作業データ領域外です"
  ],
  [
    "一致性记录父目录的身份无法核对",
    "The record's parent directory identity could not be verified",
    "記録の親ディレクトリの同一性を確認できません"
  ],
  [
    "记录不是允许容量内的普通文件",
    "The record is not a regular file within the allowed size",
    "記録が許容サイズ内の通常ファイルではありません"
  ],
  [
    "读取期间记录已变化",
    "The record changed while being read",
    "読み取り中に記録が変わりました"
  ],
  [
    "一致性修复账本无法校验，原文件与恢复候选均已保留。",
    "The consistency repair ledger could not be verified. Original files and recovery candidates are preserved.",
    "整合性修復の台帳を検証できません。元のファイルと復旧候補は保持されています。"
  ],
  [
    "来源记录超出容量或存在重复身份",
    "Source records exceed capacity or contain duplicate identities",
    "情報源の記録が容量を超えているか、ID が重複しています"
  ],
  [
    "检查期间此来源已变化，请稍后重新检查。",
    "This source changed during inspection. Inspect again shortly.",
    "確認中に情報源が変わりました。しばらくしてから再確認してください。"
  ],
  [
    "检查期间",
    "During inspection",
    "確認中"
  ],
  [
    "主记录缺失，保留了旧备份。",
    "The primary record is missing; an older backup is retained.",
    "主記録がありません。以前のバックアップは保持されています。"
  ],
  [
    "一致性问题数量过多，请先处理来源不可读取的问题。",
    "Too many consistency findings. Resolve unreadable sources first.",
    "整合性の問題が多すぎます。先に読み取れない情報源を処理してください。"
  ],
  [
    "一致性检查已过期，或该记录不支持此恢复方式。",
    "The inspection expired, or this record does not support this recovery method.",
    "確認結果が期限切れか、この記録はこの復旧方法に対応していません。"
  ],
  [
    "主记录或备份在检查之后已变化，请重新检查。",
    "The primary record or backup changed after inspection. Inspect again.",
    "確認後に主記録またはバックアップが変わりました。再確認してください。"
  ],
  [
    "只有损坏或缺失的观测记录，才能使用已经校验的备份恢复。",
    "Only corrupt or missing observation records can be restored from a verified backup.",
    "検証済みバックアップから復元できるのは、破損または欠落した観測記録だけです。"
  ],
  [
    "此记录已有待重启恢复，请先检查原恢复请求。",
    "This record already has a recovery awaiting restart. Inspect the original request first.",
    "この記録には再起動待ちの復旧があります。先に元の要求を確認してください。"
  ],
  [
    "恢复工作目录的身份无法核对",
    "The recovery work directory's identity could not be verified",
    "復旧作業用ディレクトリの同一性を確認できません"
  ],
  [
    "恢复候选或原始备份的完整字节不一致",
    "The candidate or original backup bytes do not match",
    "復旧候補または原本バックアップの完全なバイト列が一致しません"
  ],
  [
    "恢复请求编号已用于其他内容",
    "This recovery request ID belongs to different content",
    "この復旧要求 ID は別の内容で使用済みです"
  ],
  [
    "恢复记录已变化，请刷新后重新确认。",
    "Recovery records changed. Refresh and confirm again.",
    "復旧記録が変わりました。再読込して確認し直してください。"
  ],
  [
    "恢复预览已过期，请重新检查。",
    "The recovery preview expired. Inspect again.",
    "復旧プレビューが期限切れです。再確認してください。"
  ],
  [
    "原记录或备份已变化，未暂存旧恢复计划。",
    "The original record or backup changed. The old recovery plan was not staged.",
    "元の記録またはバックアップが変わったため、以前の復旧計画は準備されませんでした。"
  ],
  [
    "恢复暂存期间源记录已变化",
    "The source record changed while staging recovery",
    "復旧準備中に元の記録が変わりました"
  ],
  [
    "此恢复请求当前不能取消",
    "This recovery request cannot currently be cancelled",
    "この復旧要求は現在キャンセルできません"
  ],
  [
    "恢复只能在工作域载入之前执行",
    "Recovery is allowed only before work domains are loaded",
    "復旧は作業データ領域の読み込み前にのみ実行できます"
  ],
  [
    "此工作域不允许通用备份恢复，请使用对应的恢复流程。",
    "This domain disallows general backup restoration. Use its own recovery workflow.",
    "このデータ領域は汎用バックアップ復元の対象外です。専用の復旧手順を使用してください。"
  ],
  [
    "暂存恢复候选或原始保留记录无法校验",
    "The staged candidate or preserved original record could not be verified",
    "準備済みの復旧候補または保持した原本を検証できません"
  ],
  [
    "原记录在暂存后已变化，未覆盖当前文件。",
    "The original record changed after staging. The current file was not overwritten.",
    "準備後に元の記録が変わりました。現在のファイルは上書きしていません。"
  ],
  [
    "原记录在准备写入时已变化，未覆盖当前文件。",
    "The original record changed just before writing. The current file was not overwritten.",
    "書き込み準備中に元の記録が変わりました。現在のファイルは上書きしていません。"
  ],
  [
    "恢复写入后的完整指纹尚无法确认",
    "The full fingerprint after recovery write could not be confirmed",
    "復旧書き込み後の完全な指紋を確認できません"
  ],
  [
    "一致性检查记录尚不可用，请重新检查。",
    "The consistency report is unavailable. Inspect again.",
    "整合性確認の記録を利用できません。再確認してください。"
  ],
  [
    "恢复候选中存在重复身份",
    "Duplicate identities in the recovery candidate",
    "復旧候補に重複した ID があります"
  ],
  [
    "工作目标与运行身份",
    "Work goals and run identities",
    "作業目標と実行 ID"
  ],
  [
    "资料包与项目知识",
    "Context packs and project knowledge",
    "資料パックとプロジェクトの知識"
  ],
  [
    "资料包完整指纹校验失败",
    "Context pack fingerprint verification failed",
    "資料パックの完全な指紋の検証に失敗しました"
  ],
  [
    "规程版本与创建回执",
    "Playbook versions and creation receipts",
    "手順書の版と作成記録"
  ],
  [
    "周期工作与发生身份",
    "Recurring work and occurrence identities",
    "定期作業と実行回の ID"
  ],
  [
    "工作动作与结项记录",
    "Work actions and project closure records",
    "作業操作とプロジェクト完了記録"
  ],
  [
    "工作批次与固定命令",
    "Work batches and fixed commands",
    "作業バッチと固定コマンド"
  ],
  [
    "项目预算与启动账本",
    "Project budgets and start ledger",
    "プロジェクトの予算と開始台帳"
  ],
  [
    "交接与决策记录",
    "Handoff and decision records",
    "引き継ぎと決定の記録"
  ],
  [
    "封存交付身份",
    "Sealed delivery identities",
    "封存済み成果物の ID"
  ],
  [
    "里程碑发布计划",
    "Milestone release plans",
    "マイルストーンのリリース計画"
  ],
  [
    "基线指纹校验失败",
    "Baseline fingerprint verification failed",
    "基準の指紋の検証に失敗しました"
  ],
  [
    "基线正文指纹校验失败",
    "Baseline body fingerprint verification failed",
    "基準の本文の指紋の検証に失敗しました"
  ],
  [
    "基线候选中的审阅引用不完整",
    "Review references in the baseline candidate are incomplete",
    "基準の復旧候補のレビュー参照が不完全です"
  ],
  [
    "追溯候选证据校验失败",
    "Traceability candidate evidence verification failed",
    "追跡の復旧候補の証拠を検証できません"
  ],
  [
    "追溯候选回执不完整",
    "Traceability candidate receipts are incomplete",
    "追跡の復旧候補の操作記録が不完全です"
  ],
  [
    "运行比较结论",
    "Run comparison conclusions",
    "実行比較の結論"
  ],
  [
    "比较候选证据校验失败",
    "Comparison candidate evidence verification failed",
    "比較の復旧候補の証拠を検証できません"
  ],
  [
    "比较候选回执不完整",
    "Comparison candidate receipts are incomplete",
    "比較の復旧候補の操作記録が不完全です"
  ],
  [
    "个人工作视图与位置",
    "Personal work views and locations",
    "個人の作業ビューと表示位置"
  ],
  [
    "目标、阶段与固定运行",
    "Goals, stages, and fixed runs",
    "目標、段階、固定された実行"
  ],
  [
    "目标所属项目",
    "Goal's project",
    "目標の所属プロジェクト"
  ],
  [
    "当前计划的资料包",
    "Context packs in the current plan",
    "現在の計画の資料パック"
  ],
  [
    "固定运行的任务身份",
    "Task identities in a fixed run",
    "固定された実行のタスク ID"
  ],
  [
    "历史运行资料来源",
    "Historical run sources",
    "過去の実行の資料元"
  ],
  [
    "接受决定的程序证据",
    "Program evidence for an acceptance decision",
    "受け入れ判断のプログラム検証記録"
  ],
  [
    "实际任务与工作域归属",
    "Actual tasks and work ownership",
    "実際のタスクと作業の所属"
  ],
  [
    "任务所属工作目标",
    "Task's work goal",
    "タスクの所属目標"
  ],
  [
    "任务所属固定运行",
    "Task's fixed run",
    "タスクの所属する固定実行"
  ],
  [
    "明确保存的资料与知识",
    "Explicitly saved sources and knowledge",
    "明示的に保存した資料と知識"
  ],
  [
    "资料所属项目",
    "Source material's project",
    "資料の所属プロジェクト"
  ],
  [
    "知识所属项目",
    "Knowledge record's project",
    "知識記録の所属プロジェクト"
  ],
  [
    "知识关联目标",
    "Knowledge record's linked goal",
    "知識記録に関連する目標"
  ],
  [
    "知识记录的原任务来源",
    "Original task source of a knowledge record",
    "知識記録の元のタスク"
  ],
  [
    "规程与目标创建回执",
    "Playbooks and goal creation receipts",
    "手順書と目標の作成記録"
  ],
  [
    "固定规程版本",
    "Fixed playbook version",
    "固定された手順書の版"
  ],
  [
    "规程创建的目标",
    "Goal created from a playbook",
    "手順書から作成した目標"
  ],
  [
    "存在未完成核对的规程创建请求，请在工作规程中检查原回执。",
    "A playbook creation request awaits reconciliation. Inspect its original receipt in Playbooks.",
    "手順書の作成要求に確認待ちがあります。手順書で元の操作記録を確認してください。"
  ],
  [
    "周期工作的固定规程",
    "Fixed playbook for recurring work",
    "定期作業に固定された手順書"
  ],
  [
    "发生身份的固定配置",
    "Fixed configuration of an occurrence",
    "実行回の固定設定"
  ],
  [
    "周期工作创建的目标",
    "Goal created by recurring work",
    "定期作業で作成した目標"
  ],
  [
    "周期工作准备的运行",
    "Run prepared by recurring work",
    "定期作業で準備した実行"
  ],
  [
    "周期工作存在需要核对的发生记录，请读取原目标后处理。",
    "Recurring work has occurrences needing reconciliation. Read the original goal before resolving them.",
    "定期作業に確認が必要な実行回があります。元の目標を読み取ってから処理してください。"
  ],
  [
    "承接、返工与项目结项",
    "Adoption, rework, and project closure",
    "既存作業の引き継ぎ、手直し、プロジェクトの完了"
  ],
  [
    "工作动作所属项目",
    "Work action's project",
    "作業操作の所属プロジェクト"
  ],
  [
    "工作动作的结果目标",
    "Work action's resulting goal",
    "作業操作で作成した目標"
  ],
  [
    "结项决定所属项目",
    "Project closure decision's project",
    "完了判断の対象プロジェクト"
  ],
  [
    "批次成员与准备结果",
    "Batch members and preparation results",
    "バッチの構成目標と準備結果"
  ],
  [
    "固定批次目标",
    "Fixed batch goal",
    "バッチで固定された目標"
  ],
  [
    "批次结果运行",
    "Batch result run",
    "バッチ結果の実行"
  ],
  [
    "执行容量与用量归属",
    "Execution capacity and usage ownership",
    "実行容量と使用量の帰属"
  ],
  [
    "预算规则所属项目",
    "Budget policy's project",
    "予算ルールの所属プロジェクト"
  ],
  [
    "启动记录所属计量周期",
    "Start record's measurement period",
    "開始記録の計測期間"
  ],
  [
    "启动记录的实际任务",
    "Actual task for a start record",
    "開始記録に対応する実際のタスク"
  ],
  [
    "工作交接、决策与知识发布",
    "Work handoffs, decisions, and knowledge publication",
    "作業の引き継ぎ、決定、知識の公開"
  ],
  [
    "交接的原工作目标",
    "Original work goal in a handoff",
    "引き継ぎ元の作業目標"
  ],
  [
    "决策影响的目标",
    "Goal affected by a decision",
    "決定の影響を受ける目標"
  ],
  [
    "明确发布的知识记录",
    "Explicitly published knowledge record",
    "明示的に公開した知識記録"
  ],
  [
    "程序验收记录与原运行",
    "Program verification records and original runs",
    "プログラム検証記録と元の実行"
  ],
  [
    "程序验收记录尚不可读取",
    "Program verification records cannot yet be read",
    "プログラム検証記録をまだ読み取れません"
  ],
  [
    "程序验收关联的目标",
    "Goal linked to program verification",
    "プログラム検証に関連する目標"
  ],
  [
    "程序验收关联的运行",
    "Run linked to program verification",
    "プログラム検証に関連する実行"
  ],
  [
    "程序验收仍有进程域需要恢复确认。",
    "Program verification still has process domains awaiting recovery confirmation.",
    "プログラム検証に、復旧確認を待つプロセス領域があります。"
  ],
  [
    "交付版本与接受来源",
    "Delivery versions and acceptance sources",
    "成果物の版と受け入れの根拠"
  ],
  [
    "交付版本的接受来源",
    "Acceptance source for a delivery version",
    "成果物の版の受け入れ根拠"
  ],
  [
    "里程碑固定成员与交付版本",
    "Fixed milestone members and delivery versions",
    "マイルストーンの固定構成と成果物の版"
  ],
  [
    "里程碑目标成员",
    "Goal in a milestone",
    "マイルストーンの構成目標"
  ],
  [
    "里程碑选择的交付版本",
    "Delivery version selected for a milestone",
    "マイルストーンで選択した成果物の版"
  ],
  [
    "保存结果无法确认，请重新启动后读取本机记录；当前输入应先保留。",
    "The save result cannot be confirmed. Restart and read local records; preserve your current input first.",
    "保存結果を確認できません。現在の入力を保持してから、再起動してこのコンピューターの記録を読み取ってください。"
  ],
  [
    "继续以右侧运行作为参考",
    "Continue using the right-hand run as reference",
    "右側の実行を参考に続行"
  ],
  [
    "保留左侧运行的方案依据",
    "Retain the rationale from the left-hand run",
    "左側の実行の方針と根拠を保持"
  ],
  [
    "差异需要进一步调查",
    "Investigate the differences further",
    "差異をさらに調査"
  ],
  [
    "根据差异准备返工",
    "Prepare rework based on the differences",
    "差異に基づいて手直しを準備"
  ],
  [
    "发生变化",
    "Changed",
    "変更あり"
  ],
  [
    "保持一致",
    "Unchanged",
    "変更なし"
  ],
  [
    "上次比较结论无法恢复，请检查保留的原记录。",
    "The previous comparison conclusion could not be restored. Inspect the preserved original record.",
    "前回の比較結論を復元できません。保持された元の記録を確認してください。"
  ],
  [
    "比较结论已保存，执行记录与原文件保持不变。",
    "Comparison conclusion saved. Run records and original files are unchanged.",
    "比較結論を保存しました。実行記録と元のファイルは変更していません。"
  ],
  [
    "从两次运行中判断变化",
    "Understand what changed between two runs",
    "2 つの実行から変化を判断"
  ],
  [
    "比较当时固定的工作约定和记录的执行证据，再保存自己的判断。",
    "Compare the work agreements fixed at the time and recorded execution evidence, then save your judgment.",
    "当時固定された作業条件と実行の記録を比較し、自分の判断を保存します。"
  ],
  [
    "刷新结论",
    "Refresh conclusions",
    "結論を再読込"
  ],
  [
    "比较结论尚未收到确认。请先核对原请求，再开始另一份结论。",
    "The comparison conclusion is not yet acknowledged. Reconcile the original request before starting another.",
    "比較結論の保存結果が未確認です。次の結論を作成する前に元の要求を確認してください。"
  ],
  [
    "左侧：较早方案",
    "Left: earlier approach",
    "左側：以前の方針"
  ],
  [
    "比较左侧运行",
    "Left-hand run",
    "左側の実行を選択"
  ],
  [
    "选择运行",
    "Choose a run",
    "実行を選択"
  ],
  [
    "交换比较方向",
    "Swap comparison direction",
    "比較の向きを入れ替え"
  ],
  [
    "右侧：待评估方案",
    "Right: approach under review",
    "右側：評価する方針"
  ],
  [
    "比较右侧运行",
    "Right-hand run",
    "右側の実行を選択"
  ],
  [
    "比较真实运行记录",
    "Compare actual run records",
    "実際の実行記録を比較"
  ],
  [
    "右侧运行",
    "Right-hand run",
    "右側の実行"
  ],
  [
    "左侧运行",
    "Left-hand run",
    "左側の実行"
  ],
  [
    "记录的 Token 用量",
    "Reported token usage",
    "報告されたトークン使用量"
  ],
  [
    "另有 {count} 个阶段未报告用量",
    "{count} additional stages did not report usage",
    "ほかに {count} 段階で使用量が未報告です"
  ],
  [
    "记录的完成阶段用时合计",
    "Sum of recorded completed-stage durations",
    "完了した段階の記録済み所要時間の合計"
  ],
  [
    "另有 {count} 个阶段未记录完成用时",
    "{count} additional stages have no completed duration",
    "ほかに {count} 段階で完了までの時間が未記録です"
  ],
  [
    "用时是各阶段已记录时长的合计，不代表并行工作的墙钟耗时。",
    "Duration sums recorded stage times; it does not represent elapsed wall-clock time for parallel work.",
    "時間は各段階の記録済み時間の合計です。並列作業全体の実際の経過時間ではありません。"
  ],
  [
    "打开这次运行的审阅",
    "Open this run's review",
    "この実行のレビューを開く"
  ],
  [
    "只显示发生变化的项目",
    "Show changed entries only",
    "変更のある項目だけ表示"
  ],
  [
    "正在查看已保存的历史比较",
    "Viewing a saved historical comparison",
    "保存済みの過去の比較を表示中"
  ],
  [
    "来自本次重新读取的记录",
    "Based on records read for this comparison",
    "今回読み取った記録に基づく比較"
  ],
  [
    "重新读取这两次运行",
    "Read these two runs again",
    "この 2 つの実行を再読込"
  ],
  [
    "运行差异项目",
    "Run difference entries",
    "実行の差異項目"
  ],
  [
    "左侧指纹",
    "Left fingerprint",
    "左側の指紋"
  ],
  [
    "右侧指纹",
    "Right fingerprint",
    "右側の指紋"
  ],
  [
    "这项固定内容保持一致。",
    "This fixed content is unchanged.",
    "この固定内容に変更はありません。"
  ],
  [
    "差异文本预览已缩短。两侧指纹覆盖完整原始内容，可回到原运行查看完整输入与证据。",
    "The text preview was shortened. Both fingerprints cover the complete original content; open the original runs for full inputs and evidence.",
    "テキストプレビューは短縮されています。両側の指紋は元の内容全体を対象とします。完全な入力と証拠は元の実行で確認できます。"
  ],
  [
    "记录比较后的决定",
    "Record your decision after comparison",
    "比較後の判断を記録"
  ],
  [
    "保存前重新读取两侧来源。结论只记录判断，不会切换工作版本或启动任务。",
    "Both sources are reread before saving. A conclusion records judgment without switching work versions or starting tasks.",
    "保存前に両側の情報源を再読込します。結論は判断を記録するもので、作業版の切り替えやタスクの開始は行いません。"
  ],
  [
    "比较结论",
    "Comparison conclusion",
    "比較の結論"
  ],
  [
    "哪些差异支持这个判断",
    "Which differences support this judgment?",
    "この判断を裏付ける差異"
  ],
  [
    "比较结论草稿尚未保存到本机，请先保留输入。",
    "The conclusion draft has not been saved locally. Preserve your input first.",
    "結論の下書きをこのコンピューターに保存できていません。先に入力を保持してください。"
  ],
  [
    "重新核对并保存比较结论",
    "Recheck and save the comparison conclusion",
    "再確認して比較結論を保存"
  ],
  [
    "比较两次真实运行，理解改善从哪里发生",
    "Compare real runs to understand the source of improvements",
    "実際の実行を比較し、改善の理由を確認"
  ],
  [
    "当前目标不足两次运行。修改计划并准备新的运行后，就能保留两侧固定依据进行比较。",
    "This goal has fewer than two runs. Revise the plan and prepare another run to compare both fixed inputs.",
    "この目標には実行が 2 回未満です。計画を変更して新しい実行を準備すると、両側の固定入力を比較できます。"
  ],
  [
    "请选择两个不同的运行。未报告的用量与缺失证据会明确列出。",
    "Choose two different runs. Unreported usage and missing evidence are identified explicitly.",
    "異なる 2 つの実行を選択してください。未報告の使用量と欠落した根拠は明示されます。"
  ],
  [
    "保存的比较与判断",
    "Saved comparisons and decisions",
    "保存した比較と判断"
  ],
  [
    "查看保存的比较",
    "View saved comparison",
    "保存した比較を表示"
  ],
  [
    "比较结论与固定依据已导出。",
    "The conclusion and its fixed evidence have been exported.",
    "比較結論と固定された根拠をエクスポートしました。"
  ],
  [
    "导出比较结论",
    "Export comparison conclusion",
    "比較結論をエクスポート"
  ],
  [
    "将结论带入返工预览",
    "Use this conclusion in a rework preview",
    "この結論を手直しのプレビューに引き継ぐ"
  ],
  [
    "已暂存，等待下次启动",
    "Staged for the next startup",
    "次回起動時の復旧を準備済み"
  ],
  [
    "正在确认恢复写入",
    "Confirming recovery write",
    "復旧の書き込みを確認中"
  ],
  [
    "恢复写入已确认",
    "Recovery write confirmed",
    "復旧の書き込みを確認済み"
  ],
  [
    "恢复被来源变化阻止",
    "Recovery blocked by source changes",
    "情報源の変更により復旧を停止"
  ],
  [
    "已取消此恢复",
    "Recovery cancelled",
    "この復旧をキャンセル済み"
  ],
  [
    "原恢复请求无法校验，请保留本机记录。",
    "The original recovery request could not be verified. Preserve local records.",
    "元の復旧要求を検証できません。このコンピューターの記録を保持してください。"
  ],
  [
    "恢复候选与原始文件均已保留；下次安全重启时才会核对并恢复。",
    "The candidate and original file are preserved. They will be verified and restored only on the next safe restart.",
    "復旧候補と元のファイルを保持しました。次回の安全な再起動時に確認して復元します。"
  ],
  [
    "让每份记录都能找到原来的依据",
    "Keep every record connected to its original evidence",
    "すべての記録を、元の根拠につなぐ"
  ],
  [
    "检查本机工作域的记录结构与跨域引用；交付文件的实际字节在交付完整性检查中另行核验。",
    "Inspect local record structures and references between work domains. Delivery file bytes are checked separately by delivery integrity verification.",
    "このコンピューターの記録構造とデータ領域間の参照を確認します。成果物ファイルの実際のバイト列は、成果物の完全性確認で別途検証します。"
  ],
  [
    "检查工作域一致性",
    "Inspect work data consistency",
    "作業データの整合性を確認"
  ],
  [
    "恢复暂存尚未收到确认。请核对同一个请求，已暂存的候选不会重复创建。",
    "Recovery staging has not been acknowledged. Reconcile the same request; staged candidates will not be duplicated.",
    "復旧準備の結果が未確認です。同じ要求を照会してください。準備済み候補は重複作成されません。"
  ],
  [
    "核对并重试原恢复暂存",
    "Reconcile and retry the original recovery staging",
    "元の復旧準備を確認して再試行"
  ],
  [
    "有 {count} 份观测记录等待重启恢复",
    "{count} observation records await recovery on restart",
    "{count} 件の観測記録が再起動時の復旧を待っています"
  ],
  [
    "应用会先安全停止当前工作，再在载入工作域前核对原文件。来源变化时会保留现状并报告。",
    "The app safely stops current work, then verifies original files before loading work domains. Changed sources are preserved and reported.",
    "アプリは現在の作業を安全に停止し、データ領域の読み込み前に元のファイルを確認します。情報源が変わっている場合は現状を保持して報告します。"
  ],
  [
    "检查并安全重启",
    "Review and restart safely",
    "確認して安全に再起動"
  ],
  [
    "本次记录与引用检查通过",
    "Record and reference checks passed",
    "記録と参照の確認に合格しました"
  ],
  [
    "检查完成，仍有记录需要处理",
    "Inspection completed with records needing attention",
    "確認は完了しましたが、対応が必要な記録があります"
  ],
  [
    "本次检查未覆盖全部来源",
    "This inspection did not cover all sources",
    "今回の確認には未確認の情報源があります"
  ],
  [
    "检查 {sources} 个来源与 {ledgers} 份记录文件",
    "Inspected {sources} sources and {ledgers} record files",
    "{sources} 個の情報源と {ledgers} 個の記録ファイルを確認"
  ],
  [
    "一致性检查与恢复记录已导出。",
    "Consistency findings and recovery records exported.",
    "整合性の確認結果と復旧記録をエクスポートしました。"
  ],
  [
    "导出本次检查",
    "Export this inspection",
    "今回の確認結果をエクスポート"
  ],
  [
    "需要核对的引用",
    "References needing review",
    "確認が必要な参照"
  ],
  [
    "包含其他项目",
    "Include other projects",
    "他のプロジェクトを含める"
  ],
  [
    "当前显示范围没有发现引用问题。",
    "No reference issues found in the current scope.",
    "現在の表示範囲に参照の問題は見つかりませんでした。"
  ],
  [
    "当前显示范围没有结果，但未读取的来源仍需重新检查。",
    "No findings in this scope, but unread sources still need inspection.",
    "現在の表示範囲に結果はありませんが、未読の情報源は再確認が必要です。"
  ],
  [
    "需要先处理",
    "Resolve first",
    "先に処理が必要"
  ],
  [
    "需要核对",
    "Needs review",
    "確認が必要"
  ],
  [
    "打开原工作位置",
    "Open original work location",
    "元の作業位置を開く"
  ],
  [
    "显示更多问题",
    "Show more findings",
    "問題をさらに表示"
  ],
  [
    "实际读取的工作域",
    "Work domains actually read",
    "実際に読み取ったデータ領域"
  ],
  [
    "读取稳定",
    "Stable read",
    "安定した読み取り"
  ],
  [
    "尚未完整读取",
    "Not fully read",
    "読み取り未完了"
  ],
  [
    "{records} 条身份，{references} 条引用",
    "{records} identities, {references} references",
    "{records} 件の ID、{references} 件の参照"
  ],
  [
    "主记录与已知备份",
    "Primary records and known backups",
    "主記録と既知のバックアップ"
  ],
  [
    "只对明确允许的观测记录提供备份恢复。任务、调度、预算及创建回执由各自工作域处理，不能通用回滚。",
    "Backup recovery is available only for explicitly allowed observation records. Tasks, scheduling, budgets, and creation receipts use their own workflows and cannot be rolled back generically.",
    "バックアップ復旧は、明示的に許可した観測記録だけが対象です。タスク、スケジュール、予算、作成記録は専用手順で処理し、汎用の巻き戻しは行いません。"
  ],
  [
    "主记录结构已校验",
    "Primary record structure verified",
    "主記録の構造を検証済み"
  ],
  [
    "尚无主记录",
    "No primary record yet",
    "主記録はまだありません"
  ],
  [
    "主记录无法校验",
    "Primary record could not be verified",
    "主記録を検証できません"
  ],
  [
    "记录版本 {revision}",
    "Record revision {revision}",
    "記録の改訂 {revision}"
  ],
  [
    "备份已校验",
    "Backup verified",
    "バックアップを検証済み"
  ],
  [
    "尚无已知备份",
    "No known backup yet",
    "既知のバックアップはまだありません"
  ],
  [
    "备份无法校验",
    "Backup could not be verified",
    "バックアップを検証できません"
  ],
  [
    "预览具体恢复",
    "Preview this recovery",
    "この復旧内容をプレビュー"
  ],
  [
    "先检查来源，再决定怎样恢复",
    "Inspect the sources before choosing a recovery",
    "情報源を確認してから復旧方法を選択"
  ],
  [
    "本次检查读取完整工作身份与引用。读取失败、运行期间发生变化、引用缺失会分别说明。",
    "This check reads complete work identities and references. Read failures, concurrent changes, and missing references are reported separately.",
    "作業 ID と参照をすべて読み取ります。読み取り失敗、確認中の変更、参照の欠落を区別して報告します。"
  ],
  [
    "可追溯的恢复记录",
    "Traceable recovery records",
    "追跡可能な復旧記録"
  ],
  [
    "候选版本 {revision}，{records} 条记录",
    "Candidate revision {revision}, {records} records",
    "候補の改訂 {revision}、{records} 件の記録"
  ],
  [
    "取消此恢复请求",
    "Cancel this recovery request",
    "この復旧要求をキャンセル"
  ],
  [
    "恢复写入已经确认。再次检查工作域，确认当前引用状态。",
    "The recovery write is confirmed. Inspect work domains again to confirm current references.",
    "復旧の書き込みを確認しました。データ領域を再確認し、現在の参照状態を確認してください。"
  ],
  [
    "核对备份恢复计划",
    "Review the backup recovery plan",
    "バックアップの復旧計画を確認"
  ],
  [
    "当前损坏文件会单独保留。恢复候选来自已校验的较早记录，可能不包含最近的改动。只有下次启动时原文件仍与本预览一致，才会写入候选。",
    "The corrupt file will be retained separately. The candidate is an older verified record and may omit recent changes. It will be written on the next startup only if the original file still matches this preview.",
    "破損ファイルは別途保持します。候補は検証済みの以前の記録であり、最近の変更を含まない場合があります。次回起動時に元のファイルがこのプレビューと一致する場合だけ、候補を書き込みます。"
  ],
  [
    "原文件完整指纹",
    "Full original-file fingerprint",
    "元のファイル全体の指紋"
  ],
  [
    "原文件缺失",
    "Original file is missing",
    "元のファイルがありません"
  ],
  [
    "候选完整指纹",
    "Full candidate fingerprint",
    "候補全体の指紋"
  ],
  [
    "候选内容",
    "Candidate content",
    "候補の内容"
  ],
  [
    "版本 {revision}，{records} 条记录，{bytes} 字节",
    "Revision {revision}, {records} records, {bytes} bytes",
    "改訂 {revision}、{records} 件の記録、{bytes} バイト"
  ],
  [
    "为什么选择这份恢复候选",
    "Why choose this recovery candidate?",
    "この復旧候補を選ぶ理由"
  ],
  [
    "我已核对较早记录版本，允许在下次启动时执行这份恢复计划。",
    "I reviewed the older record revision and authorize this recovery plan on the next startup.",
    "以前の記録の改訂を確認し、次回起動時にこの復旧計画を実行することを許可します。"
  ],
  [
    "保留原文件并暂存恢复计划",
    "Preserve the original and stage the recovery plan",
    "原本を保持して復旧計画を準備"
  ],
  [
    "安全重启以应用已确认的恢复",
    "Restart safely to apply confirmed recovery",
    "確認済みの復旧を適用するため安全に再起動"
  ],
  [
    "将按正常退出流程停止受管运行、保存记录，再重新启动。未完成的安全退出会显示原因；不会强制结束未知进程。",
    "Normal shutdown will stop managed runs and save records before restarting. Any incomplete shutdown is explained; unknown processes are not forcibly terminated.",
    "通常の終了手順で管理対象の実行を停止し、記録を保存してから再起動します。安全な終了が完了しない場合は理由を表示し、不明なプロセスを強制終了しません。"
  ],
  [
    "候选版本 {revision}",
    "Candidate revision {revision}",
    "候補の改訂 {revision}"
  ],
  [
    "正在安全退出并准备重新启动。",
    "Shutting down safely and preparing to restart.",
    "安全に終了し、再起動を準備しています。"
  ],
  [
    "应用已确认恢复并安全重启",
    "Apply confirmed recovery and restart safely",
    "確認済みの復旧を適用して安全に再起動"
  ],
  [
    "备份项目尚不存在或仍在恢复中，请先核对项目记录。",
    "The backup project does not exist yet or is still being restored. Inspect its records first.",
    "バックアップ対象のプロジェクトが存在しないか、復旧中です。先に記録を確認してください。"
  ],
  [
    "项目记录在汇总期间发生变化，请重新预览备份。",
    "Project records changed while being collected. Preview the backup again.",
    "集約中にプロジェクトの記録が変わりました。バックアップを再プレビューしてください。"
  ],
  [
    "备份中的封存来源与原项目身份不一致。",
    "A sealed backup source does not match the original project identity.",
    "バックアップの封存元が元のプロジェクト ID と一致しません。"
  ],
  [
    "选择项目迁移资料包",
    "Choose a project migration package",
    "プロジェクト移行パッケージを選択"
  ],
  [
    "当前没有已确认的待重启恢复计划。",
    "There is no confirmed recovery plan awaiting restart.",
    "再起動待ちの確認済み復旧計画はありません。"
  ],
  [
    "运行比较草稿无法校验，请保留原始内容。",
    "The comparison draft could not be verified. Preserve its original contents.",
    "比較の下書きを検証できません。元の内容を保持してください。"
  ],
  [
    "运行比较草稿不属于当前两侧证据，请保留原始内容。",
    "The comparison draft does not match the evidence on both sides. Preserve its original contents.",
    "比較の下書きが現在の両側の証拠と一致しません。元の内容を保持してください。"
  ],
  [
    "待确认运行比较请求过大，请保留原始内容。",
    "The pending comparison request is too large. Preserve its original contents.",
    "確認待ちの比較要求が大きすぎます。元の内容を保持してください。"
  ],
  [
    "待确认运行比较请求不属于当前目标，请保留原始内容。",
    "The pending comparison request belongs to a different goal. Preserve its original contents.",
    "確認待ちの比較要求は現在の目標に属していません。元の内容を保持してください。"
  ],
  [
    "运行比较原请求尚未持久保存，请先保留输入。",
    "The original comparison request is not durably saved. Preserve your input first.",
    "元の比較要求を永続保存できていません。先に入力を保持してください。"
  ],
  [
    "本机比较草稿需要先处理，未提交新的比较结论。",
    "Resolve the local comparison draft first. No new conclusion has been submitted.",
    "先にこのコンピューターの比較下書きを処理してください。新しい結論は未送信です。"
  ],
  [
    "复制原始恢复内容",
    "Copy original recovery content",
    "元の復旧内容をコピー"
  ],
  [
    "核对已保存记录并清除此本机草稿",
    "Check saved records and clear this local draft",
    "保存済み記録を確認してこのコンピューターの下書きを消去"
  ],
  [
    "目标来源尚未完整读取，引用状态不能确认。",
    "The target source has not been fully read; its reference cannot be confirmed.",
    "参照先の情報源を完全に読み取れていないため、参照状態を確認できません。"
  ],
  [
    "没有找到原身份，未替换为同名记录。",
    "The original identity was not found. No same-named record was substituted.",
    "元の ID が見つかりません。同名の記録への置き換えは行っていません。"
  ],
  [
    "导出工作区基线",
    "Export workspace baseline",
    "ワークスペースの基準をエクスポート"
  ],
  [
    "导出已封存交付",
    "Export sealed delivery",
    "封存済み成果物をエクスポート"
  ]
];
export const windowsEvidenceOperationsEnglish: Record<string, string> = Object.fromEntries(entries.map(([key, en]) => [key, en]));
export const windowsEvidenceOperationsJapanese: Record<string, string> = Object.fromEntries(entries.map(([key, , ja]) => [key, ja]));
