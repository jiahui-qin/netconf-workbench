// 本地 Monaco 配置：注入打包好的 monaco-editor 实例，绕过 CDN。
//
// @monaco-editor/react 默认通过 @monaco-editor/loader 从 jsdelivr CDN
// 加载 monaco-editor。在内网/离线环境（如 registry.example.com 部署）CDN 不可达，
// 编辑器区域会永久停留在 "Loading..."。这里调用 loader.config({ monaco })
// 注入本地打包的实例，彻底消除 CDN 依赖。
//
// 语言 worker（JSON 校验/补全）在离线环境下省略：Monaco 会回退到主线程
// 运行 Monarch 分词器，语法高亮、编辑功能完整可用。XML / YAML / plaintext
// 本来就只用主线程分词，不受影响。

import * as monaco from 'monaco-editor';
import { loader } from '@monaco-editor/react';

// 注入本地 Monaco 实例 —— loader 不再从 CDN 拉取
loader.config({ monaco });

// 不启动语言 worker：返回 null 让 Monaco 在主线程运行语言特性
self.MonacoEnvironment = {
  getWorker() {
    return null;
  },
};

export { monaco };
