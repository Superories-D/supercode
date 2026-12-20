const entries: readonly (readonly [string, string, string])[] = [
  [
    "项目启用记录无法读取，原文件已保留。",
    "Project setup records could not be read. The original file has been preserved.",
    "プロジェクトの準備記録を読み取れません。元のファイルは保持されています。"
  ],
  [
    "项目目录可访问",
    "Project directory is accessible",
    "プロジェクトディレクトリにアクセスできます"
  ],
  [
    "项目目录无法访问",
    "Project directory is inaccessible",
    "プロジェクトディレクトリにアクセスできません"
  ],
  [
    "重新定位项目目录后可以继续保留原目标和历史运行。",
    "Relocate the project directory to continue with the existing goals and run history.",
    "プロジェクトディレクトリを再指定すると、既存の目標と実行履歴を引き継いで続行できます。"
  ],
  [
    "项目使用只读权限",
    "Project uses read-only access",
    "プロジェクトは読み取り専用です"
  ],
  [
    "只读计划不要求写入项目目录。",
    "Read-only plans do not require write access to the project directory.",
    "読み取り専用の計画では、プロジェクトディレクトリへの書き込み権限は不要です。"
  ],
  [
    "项目写入检查通过",
    "Project write check passed",
    "プロジェクトの書き込み確認に合格しました"
  ],
  [
    "已创建、持久写入并删除独立的临时检查文件。",
    "Created, durably wrote, and removed a dedicated temporary check file.",
    "確認用の一時ファイルを作成し、永続書き込みを確認して削除しました。"
  ],
  [
    "项目写入检查未完成",
    "Project write check did not complete",
    "プロジェクトの書き込み確認が完了していません"
  ],
  [
    "请检查磁盘空间与目录权限，再重新检查项目。",
    "Check disk space and directory permissions, then inspect the project again.",
    "ディスクの空き容量とディレクトリの権限を確認し、再検査してください。"
  ],
  [
    "项目存在 Git 冲突",
    "Project has Git conflicts",
    "プロジェクトに Git の競合があります"
  ],
  [
    "已读取 Git 工作区基线",
    "Git workspace baseline recorded",
    "Git ワークスペースの基準を読み取りました"
  ],
  [
    "先审阅冲突，再选择适合当前工作区的执行计划。",
    "Review the conflicts, then choose a plan suited to the current workspace.",
    "競合を確認してから、現在のワークスペースに適した計画を選択してください。"
  ],
  [
    "基线记录分支、提交与变更数量；不会暂存、提交或切换分支。",
    "Records the branch, commit, and change counts without staging, committing, or switching branches.",
    "ブランチ、コミット、変更件数を記録します。ステージング、コミット、ブランチの切り替えは行いません。"
  ],
  [
    "Git 基线尚未建立",
    "Git baseline is not established",
    "Git の基準が未確立です"
  ],
  [
    "项目可能未使用 Git，或 Git 当前不可用。文件任务仍可按计划准备。",
    "The project may not use Git, or Git is unavailable. File tasks can still be prepared.",
    "このプロジェクトは Git を使用していないか、Git を利用できません。ファイル作業の準備は可能です。"
  ],
  [
    "已发现项目说明与构建定义",
    "Project documentation and build definitions found",
    "プロジェクトの説明とビルド定義を検出しました"
  ],
  [
    "尚未发现项目说明",
    "Project documentation has not been found",
    "プロジェクトの説明が見つかりません"
  ],
  [
    "可以将需要的说明明确加入上下文，并在验收执行台配置实际程序。",
    "Select the documentation to include as context, and configure actual programs in the verification console.",
    "必要な説明をコンテキストに選択し、検証コンソールで実行プログラムを設定できます。"
  ],
  [
    "可以先创建说明文档，明确工作范围和验收方式。",
    "Start with documentation that defines the scope and acceptance criteria.",
    "作業範囲と受け入れ条件を明記した説明文書から始められます。"
  ],
  [
    "尚未检查写入能力",
    "Write access has not been checked",
    "書き込み能力は未確認です"
  ],
  [
    "目录恢复后重新检查。",
    "Inspect again after restoring directory access.",
    "ディレクトリへのアクセスを復旧してから再検査してください。"
  ],
  [
    "尚未读取项目说明",
    "Project documentation has not been read",
    "プロジェクトの説明は未読です"
  ],
  [
    "Codex CLI 已就绪",
    "Codex CLI is ready",
    "Codex CLI は準備完了です"
  ],
  [
    "以本机运行时的当前检测结果为准。",
    "Based on the current runtime check on this computer.",
    "このコンピューターのランタイムに対する現在の確認結果です。"
  ],
  [
    "已观察到可用模型账户",
    "Eligible model accounts observed",
    "利用可能なモデルアカウントを確認しました"
  ],
  [
    "模型账户需要检查",
    "Model accounts need attention",
    "モデルアカウントの確認が必要です"
  ],
  [
    "账户额度会变化；实际开始仍由调度器再次核对账户、归属和并发条件。",
    "Account capacity can change. The scheduler rechecks accounts, ownership, and concurrency before starting.",
    "アカウントの利用枠は変動します。開始前にスケジューラーがアカウント、所属、同時実行条件を再確認します。"
  ],
  [
    "请求编号已用于不同的项目准备记录",
    "This request ID belongs to a different project setup record",
    "この要求 ID は別のプロジェクト準備記録で使用済みです"
  ],
  [
    "项目启用记录已更新，请刷新后重试。",
    "Project setup records changed. Refresh and try again.",
    "プロジェクトの準備記録が更新されました。再読込してやり直してください。"
  ],
  [
    "项目准备检查已过期，请重新检查。",
    "Project readiness checks expired. Inspect again.",
    "プロジェクトの準備確認が期限切れです。再検査してください。"
  ],
  [
    "请先解决阻止执行的准备问题。",
    "Resolve the conditions that block execution first.",
    "実行を妨げている条件を先に解消してください。"
  ],
  [
    "首个工作目标不属于当前项目",
    "The first goal does not belong to this project",
    "最初の作業目標はこのプロジェクトに属していません"
  ],
  [
    "请先恢复要关联的项目和工作目标",
    "Restore the project and goal before linking them",
    "関連付ける前に、プロジェクトと作業目標をアーカイブから復元してください"
  ],
  [
    "项目准备记录已达到容量上限，请保留原记录。",
    "Project setup records have reached their capacity. Preserve the original records.",
    "プロジェクト準備記録の容量上限に達しました。元の記録を保持してください。"
  ],
  [
    "周期工作正在关闭",
    "Recurring work is shutting down",
    "定期作業を終了しています"
  ],
  [
    "周期工作记录无法校验，原文件已保留。请检查备份后重新打开客户端。",
    "Recurring work records could not be verified. The original file is preserved. Check backups before reopening the app.",
    "定期作業の記録を検証できません。元のファイルは保持されています。バックアップを確認してからアプリを開き直してください。"
  ],
  [
    "周期工作已有更新，请刷新后重新确认。",
    "Recurring work changed. Refresh and confirm again.",
    "定期作業が更新されました。再読込して確認し直してください。"
  ],
  [
    "周期工作不存在",
    "Recurring work does not exist",
    "定期作業が存在しません"
  ],
  [
    "周期工作的来源或项目配置已变化，请重新预览。",
    "The source or project configuration changed. Preview the recurring work again.",
    "元の資料またはプロジェクト設定が変わりました。定期作業を再プレビューしてください。"
  ],
  [
    "周期请求编号已用于其他内容",
    "This recurring-work request ID belongs to different content",
    "この定期作業の要求 ID は別の内容で使用済みです"
  ],
  [
    "周期工作预览已过期，请重新核对。",
    "The recurring-work preview expired. Review it again.",
    "定期作業のプレビューが期限切れです。再確認してください。"
  ],
  [
    "项目配置已变化，请重新预览周期工作。",
    "Project settings changed. Preview the recurring work again.",
    "プロジェクト設定が変わりました。定期作業を再プレビューしてください。"
  ],
  [
    "本周期还有待核对的发生记录，请先恢复或检查原目标。",
    "An occurrence still needs reconciliation. Recover it or inspect its original goal first.",
    "確認待ちの実行回があります。先に復旧するか、元の目標を確認してください。"
  ],
  [
    "项目约定已变化，需要重新预览并保存周期配置。",
    "The project agreement changed. Preview and save the recurring configuration again.",
    "プロジェクトの作業条件が変わりました。定期設定を再プレビューして保存してください。"
  ],
  [
    "上一次周期目标已缺失，请检查原记录。",
    "The previous recurring goal is missing. Inspect the original records.",
    "前回の定期作業の目標がありません。元の記録を確認してください。"
  ],
  [
    "上一项目标尚未满足继续条件，请先处理原工作。",
    "The previous goal has not met the continuation condition. Resolve its work first.",
    "前回の目標が続行条件を満たしていません。先に元の作業を処理してください。"
  ],
  [
    "上一项目标已有尚未执行或接受的新修订，请先处理原工作。",
    "The previous goal has a new revision that has not been executed or accepted. Resolve it first.",
    "前回の目標には未実行または未承認の新しい改訂があります。先に元の作業を処理してください。"
  ],
  [
    "请先恢复归档的周期工作",
    "Restore the archived recurring work first",
    "先に定期作業をアーカイブから復元してください"
  ],
  [
    "本次周期运行预览已过期，请重新核对。",
    "This occurrence preview expired. Review it again.",
    "今回の定期実行のプレビューが期限切れです。再確認してください。"
  ],
  [
    "请确认本次周期工作允许开始执行",
    "Confirm that this recurring occurrence may start execution",
    "今回の定期作業の実行開始を許可することを確認してください"
  ],
  [
    "周期发生记录不存在",
    "The recurring occurrence does not exist",
    "定期作業の実行回が存在しません"
  ],
  [
    "周期配置已暂停或改变，本次创建保留等待核对。",
    "The recurring configuration was paused or changed. Creation is retained for review.",
    "定期設定が一時停止または変更されました。作成処理は確認待ちとして保持されています。"
  ],
  [
    "周期创建记录缺少固定输入",
    "The recurring creation record lacks its fixed inputs",
    "定期作業の作成記録に固定入力がありません"
  ],
  [
    "周期目标的已保存内容发生变化，请从原目标核对后继续，不会自动执行修改后的计划。",
    "The recurring goal's saved content changed. Inspect the original goal before continuing; the edited plan will not start automatically.",
    "定期作業の保存内容が変わりました。続行前に元の目標を確認してください。変更後の計画は自動実行されません。"
  ],
  [
    "周期执行准备未返回关联身份，请核对原目标。",
    "Preparation did not return the linked run identity. Inspect the original goal.",
    "実行準備で関連する実行 ID が返されませんでした。元の目標を確認してください。"
  ],
  [
    "周期执行的固定输入与已确认配置不一致，请在原目标中检查。",
    "The fixed run inputs do not match the confirmed configuration. Inspect the original goal.",
    "固定された実行入力が確認済み設定と一致しません。元の目標を確認してください。"
  ],
  [
    "这次发生当前没有待恢复的创建操作",
    "This occurrence has no creation operation awaiting recovery",
    "この実行回には復旧待ちの作成処理がありません"
  ],
  [
    "无法确认原周期目标的身份，请先核对工作记录。",
    "The original recurring goal's identity cannot be confirmed. Inspect the work records first.",
    "元の定期作業の目標 ID を確認できません。先に作業記録を確認してください。"
  ],
  [
    "客户端离线或暂停超过允许延迟，本次发生已跳过。",
    "The app was offline or paused beyond the allowed delay. This occurrence was skipped.",
    "アプリのオフラインまたは一時停止が許容遅延を超えたため、今回の実行はスキップされました。"
  ],
  [
    "请明确确认周期工作可以自动开始执行",
    "Explicitly confirm that recurring work may start automatically",
    "定期作業の自動実行開始を明示的に許可してください"
  ],
  [
    "请选择可识别的时区",
    "Choose a recognized time zone",
    "有効なタイムゾーンを選択してください"
  ],
  [
    "无法计算下一次周期工作，请检查时区和时间设置。",
    "The next occurrence could not be calculated. Check the time zone and time settings.",
    "次回の実行時刻を計算できません。タイムゾーンと時刻設定を確認してください。"
  ],
  [
    "上次项目准备记录无法恢复，请保留原始草稿并检查。",
    "The previous project setup record could not be restored. Preserve and inspect the original draft.",
    "前回のプロジェクト準備記録を復元できません。元の下書きを保持して確認してください。"
  ],
  [
    "从项目准备到首个已接受成果",
    "From project readiness to your first accepted result",
    "プロジェクトの準備から、最初の承認済み成果まで"
  ],
  [
    "核对本机能力，建立工作目标，再用真实结果完成项目启用。",
    "Check local capabilities, establish a goal, and complete setup with a verified result.",
    "このコンピューターの実行能力を確認し、作業目標を作成して、実際の成果で準備を完了します。"
  ],
  [
    "正在检查项目…",
    "Inspecting project…",
    "プロジェクトを確認中…"
  ],
  [
    "检查当前项目",
    "Inspect current project",
    "現在のプロジェクトを確認"
  ],
  [
    "一条项目准备记录仍待确认",
    "One project setup record awaits confirmation",
    "確認待ちのプロジェクト準備記録があります"
  ],
  [
    "原请求和所选目标已保留。再次确认会查找同一次保存，不会重复记录完成。",
    "The original request and selected goal are retained. Confirming again checks the same save without recording completion twice.",
    "元の要求と選択した目標は保持されています。再確認では同じ保存結果を照会し、完了を重複記録しません。"
  ],
  [
    "继续核对原保存",
    "Reconcile the original save",
    "元の保存を確認"
  ],
  [
    "项目已定位",
    "Project located",
    "プロジェクトの場所を確認済み"
  ],
  [
    "检查执行条件",
    "Check execution conditions",
    "実行条件を確認"
  ],
  [
    "尚未确认准备检查",
    "Readiness checks not yet confirmed",
    "準備確認は未確定です"
  ],
  [
    "建立首个目标",
    "Create the first goal",
    "最初の目標を作成"
  ],
  [
    "已关联工作目标",
    "Work goal linked",
    "作業目標を関連付け済み"
  ],
  [
    "目标与验收标准待准备",
    "Goal and acceptance criteria need preparation",
    "目標と受け入れ条件を準備してください"
  ],
  [
    "接受实际成果",
    "Accept the actual result",
    "実際の成果を承認"
  ],
  [
    "接受来源暂时无法读取",
    "The acceptance source is temporarily unreadable",
    "承認元の記録を一時的に読み取れません"
  ],
  [
    "曾接受成果，当前版本需重新核对",
    "A result was accepted; the current version needs review",
    "成果の承認履歴があります。現在の版は再確認が必要です"
  ],
  [
    "完成回复之后仍需验收",
    "A completed reply still requires acceptance",
    "応答の完了後も受け入れ確認が必要です"
  ],
  [
    "当前项目目录",
    "Current project directory",
    "現在のプロジェクトディレクトリ"
  ],
  [
    "复制目录",
    "Copy directory",
    "ディレクトリをコピー"
  ],
  [
    "默认只读",
    "Read-only by default",
    "既定は読み取り専用"
  ],
  [
    "允许在工作区内修改",
    "Workspace edits allowed",
    "ワークスペース内の変更を許可"
  ],
  [
    "本次准备检查",
    "This readiness inspection",
    "今回の準備確認"
  ],
  [
    "检查模型账户",
    "Inspect model accounts",
    "モデルアカウントを確認"
  ],
  [
    "检查运行时",
    "Inspect runtime",
    "ランタイムを確認"
  ],
  [
    "已核对",
    "Checked",
    "確認済み"
  ],
  [
    "需要先解决",
    "Resolve first",
    "先に対応が必要"
  ],
  [
    "待确认",
    "Needs confirmation",
    "確認待ち"
  ],
  [
    "尚未确认",
    "Not yet confirmed",
    "未確認"
  ],
  [
    "本次读取的工作区基线",
    "Workspace baseline read in this inspection",
    "今回読み取ったワークスペースの基準"
  ],
  [
    "暂存 {staged} · 未暂存 {unstaged} · 未跟踪 {untracked} · 冲突 {conflicts}",
    "Staged {staged} · Unstaged {unstaged} · Untracked {untracked} · Conflicts {conflicts}",
    "ステージ済み {staged} · 未ステージ {unstaged} · 未追跡 {untracked} · 競合 {conflicts}"
  ],
  [
    "此记录用于准备与对照；工作文件变化后应重新检查。",
    "Use this record for preparation and comparison. Inspect again when work files change.",
    "この記録は準備と比較に使用します。作業ファイルが変わったら再検査してください。"
  ],
  [
    "项目声明的构建与测试入口",
    "Build and test commands declared by the project",
    "プロジェクトで宣言されているビルド・テストの入口"
  ],
  [
    "这些是项目文件中的声明。到验收执行台选择实际程序与参数后，才会产生运行证据。",
    "These are declarations in project files. Actual evidence is produced only after choosing a program and arguments in the verification console.",
    "これらはプロジェクトファイル内の宣言です。検証コンソールで実際のプログラムと引数を選択して実行すると、検証記録が作成されます。"
  ],
  [
    "复制声明",
    "Copy declaration",
    "宣言をコピー"
  ],
  [
    "关联本项目的第一项工作",
    "Link this project's first work goal",
    "このプロジェクトの最初の作業を関連付け"
  ],
  [
    "启用完成以目标接受记录为依据，未验收的工作会保留在进行中。",
    "Setup completion requires goal acceptance. Unreviewed work remains in progress.",
    "準備の完了には目標の承認記録が必要です。未確認の作業は進行中として残ります。"
  ],
  [
    "选择首个工作目标",
    "Choose the first work goal",
    "最初の作業目標を選択"
  ],
  [
    "稍后选择工作目标",
    "Choose a work goal later",
    "作業目標は後で選択"
  ],
  [
    "保存检查与启用进度",
    "Save checks and setup progress",
    "確認結果と準備状況を保存"
  ],
  [
    "继续首个工作目标",
    "Continue the first work goal",
    "最初の作業目標を続行"
  ],
  [
    "先把执行条件检查清楚",
    "Start by checking execution conditions",
    "実行条件の確認から始めましょう"
  ],
  [
    "检查项目可访问性、写入能力、Git 基线、构建声明、CLI 和模型账户。结果会说明已确认与尚未确认的部分。",
    "Inspect directory access, write access, Git state, build declarations, the CLI, and model accounts. Confirmed and unconfirmed findings are identified separately.",
    "ディレクトリへのアクセス、書き込み能力、Git の状態、ビルド宣言、CLI、モデルアカウントを確認します。確認済みと未確認の結果を区別して表示します。"
  ],
  [
    "开始项目准备检查",
    "Start project readiness checks",
    "プロジェクトの準備確認を開始"
  ],
  [
    "建立目标草稿",
    "Create a goal draft",
    "目標の下書きを作成"
  ],
  [
    "准备固定计划，等待人工开始",
    "Prepare a fixed plan and wait for manual start",
    "固定計画を準備し、手動開始を待つ"
  ],
  [
    "按已确认配置自动开始",
    "Start automatically with the confirmed configuration",
    "確認済みの設定で自動開始"
  ],
  [
    "已保留发生身份",
    "Occurrence identity reserved",
    "実行回の ID を確保済み"
  ],
  [
    "目标草稿已创建",
    "Goal draft created",
    "目標の下書きを作成済み"
  ],
  [
    "固定计划已准备",
    "Fixed plan prepared",
    "固定計画を準備済み"
  ],
  [
    "已放行执行",
    "Execution released",
    "実行を許可済み"
  ],
  [
    "本次已跳过",
    "This occurrence was skipped",
    "今回の実行はスキップ済み"
  ],
  [
    "需要核对与恢复",
    "Needs reconciliation and recovery",
    "確認と復旧が必要です"
  ],
  [
    "已转交原目标继续",
    "Handed back to the original goal",
    "元の目標に引き継ぎ済み"
  ],
  [
    "周期工作记录已保存。",
    "Recurring work records saved.",
    "定期作業の記録を保存しました。"
  ],
  [
    "让反复发生的工作有固定流程",
    "Give recurring work a reliable process",
    "繰り返す作業に、決まった手順を"
  ],
  [
    "锁定规程和项目约定，每次产生独立目标；验收记录继续由原工作管理。",
    "Pin the playbook and project agreement. Each occurrence creates its own goal, whose acceptance remains with the original work.",
    "手順書とプロジェクトの作業条件を固定します。毎回独立した目標を作成し、受け入れ記録はその作業で管理します。"
  ],
  [
    "刷新周期工作",
    "Refresh recurring work",
    "定期作業を再読込"
  ],
  [
    "建立周期工作",
    "Create recurring work",
    "定期作業を作成"
  ],
  [
    "本机草稿恢复暂不可用，请复制当前配置后再离开。",
    "Local draft recovery is unavailable. Copy the current configuration before leaving.",
    "このコンピューターでの下書き復元を利用できません。離れる前に現在の設定をコピーしてください。"
  ],
  [
    "上一次操作还没有收到确认",
    "The previous operation has not been acknowledged",
    "前回の操作の結果が未確認です"
  ],
  [
    "重试使用原来的请求身份；重新核对后可以保留本机结果并放弃重试。",
    "Retry uses the original request identity. After checking local results, you can stop retrying while retaining saved records.",
    "再試行には元の要求 ID を使います。このコンピューターの結果を確認後、保存済み記録を保持したまま再試行を停止できます。"
  ],
  [
    "已读取当前记录，请检查目标与发生历史后再进行新操作。",
    "Current records have been read. Check the goal and occurrence history before starting a new operation.",
    "現在の記録を読み取りました。新しい操作の前に目標と実行履歴を確認してください。"
  ],
  [
    "包含归档的周期工作",
    "Include archived recurring work",
    "アーカイブ済みの定期作業を含める"
  ],
  [
    "客户端运行期间检查触发时间；关闭期间不会执行任务。",
    "Triggers are checked while the app is running. Tasks do not execute while it is closed.",
    "アプリの起動中に実行時刻を確認します。アプリを閉じている間は実行されません。"
  ],
  [
    "先保存一个可复用的工作规程",
    "Save a reusable playbook first",
    "まず再利用できる手順書を保存しましょう"
  ],
  [
    "在工作规程中选定计划版本，再回来设置触发时间和每次需要的结果。",
    "Select a plan version in Playbooks, then return to set trigger times and the required result for each occurrence.",
    "手順書で計画の版を選択してから、実行時刻と毎回必要な結果を設定してください。"
  ],
  [
    "为定期检查、报告和维护建立节奏",
    "Set a cadence for reviews, reports, and maintenance",
    "定期的な確認、報告、保守の予定を作成"
  ],
  [
    "可以只创建草稿、准备待确认计划，或明确授权自动开始。每次发生都保留可恢复记录。",
    "Create drafts, prepare plans for confirmation, or explicitly authorize automatic starts. Every occurrence retains a recoverable record.",
    "下書きの作成、確認待ち計画の準備、明示的な許可による自動開始を選べます。各実行回には復旧可能な記録が残ります。"
  ],
  [
    "配置版本 {version}",
    "Configuration version {version}",
    "設定バージョン {version}"
  ],
  [
    "下一次：{time}",
    "Next: {time}",
    "次回：{time}"
  ],
  [
    "每 {minutes} 分钟",
    "Every {minutes} minutes",
    "{minutes} 分ごと"
  ],
  [
    "最近一次：{state}",
    "Latest: {state}",
    "直近：{state}"
  ],
  [
    "发生历史与恢复",
    "Occurrence history and recovery",
    "実行履歴と復旧"
  ],
  [
    "审阅或修改配置",
    "Review or edit configuration",
    "設定の確認・変更"
  ],
  [
    "预览立即运行",
    "Preview an immediate occurrence",
    "今すぐ実行する内容をプレビュー"
  ],
  [
    "暂停未来发生",
    "Pause future occurrences",
    "今後の実行を一時停止"
  ],
  [
    "恢复并启用",
    "Restore and enable",
    "復元して有効化"
  ],
  [
    "启用未来发生",
    "Enable future occurrences",
    "今後の実行を有効化"
  ],
  [
    "归档周期配置",
    "Archive recurring configuration",
    "定期設定をアーカイブ"
  ],
  [
    "配置周期工作",
    "Configure recurring work",
    "定期作業を設定"
  ],
  [
    "核对这次周期工作",
    "Review this occurrence",
    "今回の定期作業を確認"
  ],
  [
    "我确认按这些固定输入开始执行，并使用模型账户额度。",
    "I authorize execution with these fixed inputs and the use of model account capacity.",
    "この固定入力での実行開始と、モデルアカウントの利用枠の使用を許可します。"
  ],
  [
    "返回配置",
    "Return to configuration",
    "設定に戻る"
  ],
  [
    "确认创建这次工作",
    "Confirm creation of this occurrence",
    "今回の作業の作成を確認"
  ],
  [
    "周期发生历史",
    "Recurring occurrence history",
    "定期作業の実行履歴"
  ],
  [
    "暂停配置只影响后续创建；已存在目标仍从原工作中管理。",
    "Pausing a configuration affects future creation only. Existing goals remain managed in their original work.",
    "設定の一時停止は今後の作成に適用されます。既存の目標は元の作業で管理します。"
  ],
  [
    "这个配置尚未发生工作。",
    "This configuration has no occurrences yet.",
    "この設定の実行履歴はまだありません。"
  ],
  [
    "按时间触发",
    "Triggered by schedule",
    "時刻により起動"
  ],
  [
    "手动确认发生",
    "Manually confirmed occurrence",
    "手動で確認した実行"
  ],
  [
    "错过的时段已合并处理",
    "Missed periods were combined",
    "実行できなかった期間を集約済み"
  ],
  [
    "打开原工作目标",
    "Open original work goal",
    "元の作業目標を開く"
  ],
  [
    "核对并恢复本次创建",
    "Reconcile and recover this creation",
    "今回の作成を確認して復旧"
  ],
  [
    "转交原目标或跳过未创建项",
    "Hand back to the goal or skip an uncreated occurrence",
    "元の目標に引き継ぐ、または未作成の回をスキップ"
  ],
  [
    "更多发生记录",
    "More occurrence records",
    "実行記録をさらに表示"
  ],
  [
    "处理这次发生",
    "Resolve this occurrence",
    "今回の実行を処理"
  ],
  [
    "继续原请求会恢复同一次创建。转交时先核对权威创建记录，已存在目标保持原样；确认没有创建过目标才跳过。",
    "Continuing restores the same creation request. Handoff first checks authoritative creation records and keeps existing goals intact; an occurrence is skipped only after confirming no goal was created.",
    "続行すると同じ作成要求を復旧します。引き継ぎ時は正式な作成記録を確認し、既存の目標を保持します。目標が作成されていないと確認できた場合だけスキップします。"
  ],
  [
    "我确认恢复原请求；若原配置允许自动执行，本次可以继续启动。",
    "I authorize recovery of the original request, including starting execution if its original configuration permits it.",
    "元の要求の復旧を許可します。元の設定で自動実行が許可されている場合は、今回の実行開始も許可します。"
  ],
  [
    "恢复原创建请求",
    "Recover original creation request",
    "元の作成要求を復旧"
  ],
  [
    "转交或跳过的原因",
    "Reason for handoff or skipping",
    "引き継ぎまたはスキップの理由"
  ],
  [
    "核对并保存处理决定",
    "Reconcile and save the resolution",
    "確認して処理方針を保存"
  ],
  [
    "预览后保存固定版本。项目权限或约定变化时，周期工作会停下来等待重新确认。",
    "Preview and save a fixed version. Recurring work pauses for reconfirmation if project access or agreements change.",
    "プレビューして固定版を保存します。プロジェクトの権限や作業条件が変わると、定期作業は再確認を待ちます。"
  ],
  [
    "周期工作名称",
    "Recurring work name",
    "定期作業名"
  ],
  [
    "来源工作规程",
    "Source playbook",
    "元の手順書"
  ],
  [
    "锁定规程版本",
    "Pin playbook version",
    "手順書の版を固定"
  ],
  [
    "请选择参数",
    "Choose a parameter value",
    "パラメーターを選択"
  ],
  [
    "触发节奏",
    "Trigger cadence",
    "実行間隔"
  ],
  [
    "固定分钟间隔",
    "Fixed interval in minutes",
    "固定の分間隔"
  ],
  [
    "间隔分钟，最少 15 分钟",
    "Interval in minutes, at least 15",
    "間隔（分、最短 15 分）"
  ],
  [
    "当地时间",
    "Local time",
    "現地時刻"
  ],
  [
    "固定时区",
    "Fixed time zone",
    "固定タイムゾーン"
  ],
  [
    "使用 IANA 名称，例如 Asia/Shanghai；夏令时不存在的时刻跳过，重复时刻只运行一次。",
    "Use an IANA name such as Asia/Shanghai. Missing daylight-saving times are skipped; repeated times run once.",
    "Asia/Shanghai などの IANA 名を使用します。夏時間で存在しない時刻はスキップし、重複する時刻は一度だけ実行します。"
  ],
  [
    "星期日",
    "Sunday",
    "日曜日"
  ],
  [
    "星期一",
    "Monday",
    "月曜日"
  ],
  [
    "星期二",
    "Tuesday",
    "火曜日"
  ],
  [
    "星期三",
    "Wednesday",
    "水曜日"
  ],
  [
    "星期四",
    "Thursday",
    "木曜日"
  ],
  [
    "星期五",
    "Friday",
    "金曜日"
  ],
  [
    "星期六",
    "Saturday",
    "土曜日"
  ],
  [
    "每次发生之后",
    "Action for each occurrence",
    "毎回行う処理"
  ],
  [
    "离线错过时的处理",
    "Handling missed offline occurrences",
    "オフラインで実行できなかった場合"
  ],
  [
    "跳过过期发生，等待下一次",
    "Skip expired occurrences and wait for the next one",
    "期限切れの回をスキップし、次回を待つ"
  ],
  [
    "合并为一次新的发生",
    "Combine into one new occurrence",
    "新しい一回の実行に集約"
  ],
  [
    "允许延迟的分钟数",
    "Allowed delay in minutes",
    "許容遅延（分）"
  ],
  [
    "下一次发生前的条件",
    "Condition before the next occurrence",
    "次回を開始するための条件"
  ],
  [
    "上一次目标已被明确接受",
    "Previous goal explicitly accepted",
    "前回の目標が明示的に承認済み"
  ],
  [
    "上一次执行已完成或取消",
    "Previous execution completed or cancelled",
    "前回の実行が完了またはキャンセル済み"
  ],
  [
    "保存后启用未来发生",
    "Enable future occurrences after saving",
    "保存後に今後の実行を有効化"
  ],
  [
    "我确认每次到期都可按固定配置开始执行，并使用模型账户额度。人工阶段门禁仍需放行。",
    "I authorize starting each due occurrence with the fixed configuration and using model account capacity. Human stage gates still require approval.",
    "各実行時刻に固定設定で実行を開始し、モデルアカウントの利用枠を使用することを許可します。手動承認が必要な段階では引き続き許可が必要です。"
  ],
  [
    "未来五次触发时间",
    "Next five trigger times",
    "今後 5 回の実行時刻"
  ],
  [
    "保存后此配置会按时间检查发生。",
    "After saving, this configuration will check occurrences on schedule.",
    "保存後、この設定は予定時刻に実行条件を確認します。"
  ],
  [
    "保存为暂停配置，启用后才会按时间发生。",
    "Save as paused. Scheduled occurrences begin only after enabling.",
    "一時停止状態で保存します。有効化後に予定時刻の実行を開始します。"
  ],
  [
    "复制周期配置",
    "Copy recurring configuration",
    "定期設定をコピー"
  ],
  [
    "修改周期配置",
    "Edit recurring configuration",
    "定期設定を変更"
  ],
  [
    "保存已核对配置",
    "Save reviewed configuration",
    "確認済み設定を保存"
  ],
  [
    "预览周期工作与时间",
    "Preview recurring work and times",
    "定期作業と時刻をプレビュー"
  ],
  [
    "固定内容校验",
    "Fixed content checksum",
    "固定内容のチェックサム"
  ],
  [
    "只读阶段",
    "Read-only stage",
    "読み取り専用の段階"
  ],
  [
    "开始前人工放行",
    "Human approval before starting",
    "開始前に手動承認"
  ],
  [
    "查看固定阶段要求",
    "View fixed stage requirements",
    "固定された段階要件を表示"
  ],
  [
    "周期工作记录已达到保留上限。现有配置与历史仍可读取和导出，暂不能新增记录。",
    "Recurring work has reached its retention limit. Existing configurations and history remain readable and exportable; new records cannot be added.",
    "定期作業の保持上限に達しました。既存の設定と履歴の閲覧・エクスポートは可能ですが、新しい記録は追加できません。"
  ],
  [
    "周期配置与发生历史已导出；现有记录仍保留在应用中。",
    "Recurring configurations and occurrence history exported. Existing records remain in the app.",
    "定期設定と実行履歴をエクスポートしました。既存の記録はアプリ内に保持されています。"
  ],
  [
    "导出周期历史",
    "Export recurring history",
    "定期作業の履歴をエクスポート"
  ]
];
export const windowsProjectRoutinesEnglish: Record<string, string> = Object.fromEntries(entries.map(([key, en]) => [key, en]));
export const windowsProjectRoutinesJapanese: Record<string, string> = Object.fromEntries(entries.map(([key, , ja]) => [key, ja]));
