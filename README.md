# 주간 뉴스 (로그인 전용 사이트)

빌드 없는 정적 사이트입니다. `news_articles` 테이블을 읽기만 합니다.

## 설정
1. `config.js` 에 Project URL 과 **publishable 키**를 넣습니다. `sb_secret_` 키는 절대 넣지 않습니다.
2. Supabase Authentication > URL Configuration 의 Site URL 과 Redirect URLs 에 배포 주소를 등록합니다.
3. 팀원은 관리자가 미리 등록합니다(사이트에서는 가입되지 않습니다). 새 가입은 꺼 둡니다.
4. `news_articles` 에 RLS 를 켜고 등록된 팀원만 읽도록 정책을 둡니다. 접근 제한은 이 정책이 전부입니다.

## 배포
`main` 브랜치에 올리면 GitHub Pages 가 자동으로 배포합니다.

## 로컬 미리보기
이 폴더에서 `python -m http.server 8000` 실행 후 `http://localhost:8000/dev-preview.html`
(`?state=login`, `?state=empty`, `?state=error`). `dev-preview.html`, `dev-mock.js` 는 커밋되지 않습니다.

`app.js`, `style.css`, `config.js`를 고치면 `index.html`의 `?v=` 값도 바꿔야 브라우저가 새 파일을 바로 받습니다.
