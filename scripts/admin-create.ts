/**
 * 管理者アカウントを作成し、1 時間有効・1 回限りのパスキー登録トークンを表示する。
 * 公開の管理者登録機能はない。トークンは安全な経路で本人に渡し、/admin/enroll で入力してもらう。
 *
 * 使い方: pnpm admin:create <username> "<表示名>"
 *         pnpm admin:create --reissue <username>    （登録トークンの再発行）
 *         pnpm admin:create --disable <username>
 */
import "./_env";
import { closeDbForTests, getDb } from "@/server/db/client";
import { createAdminWithEnrollmentToken, issueEnrollmentToken } from "@/server/services/admin-auth-service";

async function main() {
  const [a, b, c] = process.argv.slice(2);
  if (a === "--disable" && b) {
    await getDb().adminUser.update({ where: { username: b }, data: { disabled: true } });
    console.log(`管理者 ${b} を無効化しました。既存セッションは次回アクセス時に失効します。`);
    return;
  }
  if (a === "--reissue" && b) {
    const admin = await getDb().adminUser.findUniqueOrThrow({ where: { username: b } });
    const token = await issueEnrollmentToken(admin.id);
    print(b, token);
    return;
  }
  if (!a || a.startsWith("--") || !/^[a-z0-9_.-]{3,32}$/.test(a)) {
    console.error('使い方: pnpm admin:create <username(英小文字・数字・._-)> "<表示名>"');
    process.exitCode = 2;
    return;
  }
  const { token } = await createAdminWithEnrollmentToken(a, b ?? a);
  void c;
  print(a, token);
}

function print(username: string, token: string) {
  console.log(`管理者: ${username}`);
  console.log(`登録トークン（1時間有効・1回限り）: ${token}`);
  console.log("このトークンをURLやチャットに貼らず、本人が /admin/enroll の入力欄に入力してください。");
}

main()
  .catch((e) => {
    console.error(`失敗しました: ${(e as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => closeDbForTests());
