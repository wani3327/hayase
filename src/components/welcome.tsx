export function Brand() {
  return (
    <a className="brand" href="/">
      <svg width="32" height="32" viewBox="0 0 32 32" aria-hidden="true">
        <rect width="32" height="32" rx="10" fill="#5545da" />
        <path
          d="M10 8v16M22 8v16M8 19c7 0 8-6 16-6"
          stroke="white"
          strokeWidth="3.2"
          strokeLinecap="round"
          fill="none"
        />
      </svg>
      Hayase
    </a>
  );
}
export function Welcome({ open, choose }: { open: () => void; choose: (file?: File) => void }) {
  return (
    <section id="welcome">
      <div className="intro">
        <div>
          <div className="eyebrow">뱅크샐러드 가져오기</div>
          <h1>
            내가 쓴 만큼만
            <br />
            가계부에 담아요.
          </h1>
          <p>
            결제와 환불, 친구에게 돌려받은 돈을 한데 묶어
            <br />
            실제로 지출한 금액을 확인하세요.
          </p>
          <button className="primary" data-action="file" onClick={open}>
            CSV 불러오기 <span aria-hidden="true">↑</span>
          </button>
          <button
            className="plain"
            data-action="sample"
            onClick={() => {
              window.location.hash = "sample";
            }}
          >
            예시로 시작하기 →
          </button>
        </div>
        <div className="figure">
          <div className="paper">
            <div className="receipt">
              <div className="pair">
                <b>저녁 모임</b>
                <small>정산 예시</small>
              </div>
              <hr />
              <div className="pair">
                식당 결제 <b>54,000 원</b>
              </div>
              <div className="pair green">
                친구 A 정산 <b>−18,000 원</b>
              </div>
              <div className="pair green">
                친구 B 정산 <b>−18,000 원</b>
              </div>
              <hr />
              <div className="pair">
                내 지출 <strong>18,000 원</strong>
              </div>
              <div className="barcode"></div>
            </div>
          </div>
        </div>
      </div>
      <button
        data-action="file"
        onClick={open}
        className="drop"
        id="drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          choose(e.dataTransfer.files[0]);
        }}
      >
        <span className="upload">↑</span>
        <span>
          <b>여기에 파일을 놓거나 선택하세요</b>
          <small>뱅크샐러드 CSV · TSV 또는 기존 가계부 MD</small>
        </span>
        <span className="arrow">+</span>
      </button>
    </section>
  );
}
