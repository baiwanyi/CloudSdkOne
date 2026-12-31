/**
 * ESLint 扁平配置：对齐 cloudbaseone 的通用规则，覆盖 SDK 源码与测试。
 * 复用约定：类型检查以本目录 tsconfig.json 为项目源；import 分组按 builtin → external → internal → sibling → index → type 排列，
 * 组内字母升序、组间不留空行；代码风格由 Prettier 统一，ESLint 侧重语义、安全、命名与导入规范。
 * 关键约束：全局禁用 inline 配置，不得用 eslint-disable 规避规则；运行在 Node 环境，不引入浏览器全局变量。
 */
import js from '@eslint/js'
import prettier from 'eslint-config-prettier'
import { createTypeScriptImportResolver } from 'eslint-import-resolver-typescript'
import importX from 'eslint-plugin-import-x'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
    {
        ignores: ['node_modules/**', 'coverage/**', 'coverage-unit/**', 'coverage-integration/**'],
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ['**/*.{ts,mts,cts}'],
        languageOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            globals: {
                ...globals.node,
            },
            parserOptions: {
                project: true,
                tsconfigRootDir: import.meta.dirname,
            },
        },
        plugins: {
            'import-x': importX,
        },
        settings: {
            'import-x/resolver-next': [createTypeScriptImportResolver({ project: 'tsconfig.json' })],
        },
        linterOptions: {
            noInlineConfig: true,
        },
        rules: {
            // ── 代码风格 ──
            indent: ['error', 4],
            quotes: ['error', 'single'],
            semi: ['error', 'never'],
            'no-tabs': 'error',
            // ── 安全规则（核心 JS 内置规则） ──
            'no-eval': 'error',
            'no-implied-eval': 'error',
            'no-new-func': 'error',
            'no-script-url': 'error',
            // ── eslint-plugin-import-x 规则 ──
            'import-x/first': 'error',
            'import-x/no-duplicates': 'error',
            'import-x/newline-after-import': 'error',
            'import-x/order': [
                'error',
                {
                    groups: [
                        'builtin', // 1. 核心库 (node 内置)
                        'external', // 2. 第三方依赖 (npm 包)
                        'internal', // 3. 绝对路径导入
                        'sibling', // 4. 同级相对路径 (./)
                        'index', // 5. 索引文件
                        'type', // 6. 类型导入
                    ],
                    pathGroupsExcludedImportTypes: ['builtin'],
                    'newlines-between': 'never',
                    alphabetize: {
                        order: 'asc',
                        caseInsensitive: true,
                    },
                    distinctGroup: false,
                },
            ],
            '@typescript-eslint/no-explicit-any': 'error',
            /**
             * TypeScript 命名规范（与 cloudbaseone 同口径）
             * - 默认规则：未命中其他 selector 的 unused 标识符允许下划线占位前缀（camelCase / PascalCase）
             * - 变量允许 camelCase、PascalCase 和 UPPER_CASE
             * - 布尔变量必须包含 is/has/can 等前缀（unused 的布尔变量豁免该约束）
             * - 类型（类、接口、类型别名、枚举）必须使用 PascalCase；接口禁止使用 "I" 前缀
             * - 枚举成员使用 UPPER_CASE；函数使用 camelCase
             * - 类成员允许 camelCase / PascalCase / snake_case / UPPER_CASE；下划线前缀与数字开头不参与格式校验
             * - 对象字面量属性允许任意格式；对象字面量方法与类型属性的「域:名称」写法按模式放行
             */
            '@typescript-eslint/naming-convention': [
                'error',
                {
                    selector: 'default',
                    modifiers: ['unused'],
                    format: ['camelCase', 'PascalCase'],
                    prefix: ['_'],
                },
                {
                    selector: 'variable',
                    format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
                    types: ['boolean'],
                    modifiers: ['unused'],
                },
                {
                    selector: 'variable',
                    types: ['boolean'],
                    format: ['camelCase', 'PascalCase'],
                    prefix: ['is', 'should', 'has', 'can', 'did', 'will'],
                },
                {
                    selector: 'variable',
                    format: ['camelCase', 'PascalCase', 'UPPER_CASE'],
                },
                {
                    selector: 'function',
                    format: ['camelCase', 'PascalCase'],
                },
                {
                    selector: 'memberLike',
                    format: ['camelCase', 'PascalCase', 'snake_case', 'UPPER_CASE'],
                    filter: {
                        regex: '^[_0-9]',
                        match: false,
                    },
                },
                {
                    // 泛型占位参数允许下划线前缀（与 no-unused-vars 的未使用占位约定一致）
                    selector: 'typeParameter',
                    format: ['PascalCase'],
                    leadingUnderscore: 'allow',
                },
                {
                    selector: 'typeLike',
                    format: ['PascalCase'],
                },
                {
                    // SDK 对外类型与 CloudBase 官方接口命名对齐，允许 I 前缀（如 ICallFunctionResponse）
                    selector: 'interface',
                    format: ['PascalCase'],
                },
                {
                    selector: 'enumMember',
                    format: ['UPPER_CASE'],
                },
                {
                    selector: 'objectLiteralProperty',
                    format: null,
                },
                {
                    // 命令注册名（如 content:update）按惯例用冒号分段，属对外契约而非代码内部命名
                    selector: 'objectLiteralMethod',
                    format: null,
                    filter: {
                        regex: '^[a-z][a-z0-9-]*(:[a-z][a-z0-9-]*)+$',
                        match: true,
                    },
                },
                {
                    selector: 'typeProperty',
                    format: null,
                    filter: {
                        regex: '^[a-z][a-z0-9_]*(:[a-z][a-z0-9_.-]*)+$',
                        match: true,
                    },
                },
            ],
            '@typescript-eslint/no-unused-vars': [
                'error',
                {
                    argsIgnorePattern: '^_',
                    varsIgnorePattern: '^_',
                    caughtErrorsIgnorePattern: '^_',
                    destructuredArrayIgnorePattern: '^_',
                    ignoreRestSiblings: true,
                },
            ],
        },
    },
    {
        // 声明文件中的类型属性可能直接映射外部接口或生成产物（含冒号、连字符），放宽命名约束
        files: ['**/*.d.ts'],
        rules: {
            '@typescript-eslint/naming-convention': ['error', { selector: 'typeProperty', format: null }],
        },
    },
    prettier,
)
