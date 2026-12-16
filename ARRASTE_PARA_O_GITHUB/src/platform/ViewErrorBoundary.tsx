import React from 'react';

interface ViewErrorBoundaryProps {
  viewKey: string;
  onGoHome: () => void;
  children: React.ReactNode;
}

interface ViewErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
  retryNonce: number;
}

/**
 * Isolates rendering errors inside individual platform views so a single tab
 * failure degrades cleanly without crashing the navigation shell or session.
 */
export class ViewErrorBoundary extends React.Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  state: ViewErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
    retryNonce: 0,
  };

  static getDerivedStateFromError(error: Error): Partial<ViewErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || 'Erro inesperado ao renderizar esta tela.',
    };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    console.error(`[Orbiex ViewErrorBoundary:${this.props.viewKey}]`, error, info?.componentStack);
  }

  componentDidUpdate(prevProps: ViewErrorBoundaryProps): void {
    if (prevProps.viewKey !== this.props.viewKey && this.state.hasError) {
      this.setState((prev) => ({
        hasError: false,
        errorMessage: '',
        retryNonce: prev.retryNonce + 1,
      }));
    }
  }

  private handleRetry = () => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      retryNonce: prev.retryNonce + 1,
    }));
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          data-orbiex-view-error="1"
          className="mx-auto my-8 max-w-xl rounded-2xl border border-[var(--mvz-line-strong)] bg-[#0f0e0b] p-6 text-center shadow-xl"
        >
          <p className="text-[11px] font-black uppercase tracking-[0.2em] text-[var(--mvz-gold)]">
            Recuperação Automática
          </p>
          <h2 className="mt-2 text-lg font-extrabold text-white">
            Não foi possível exibir esta aba no momento
          </h2>
          <p className="mt-2 text-[13px] leading-relaxed text-[var(--mvz-text-dim)]">
            Sua sessão continua ativa. Recarregue a aba ou volte para a tela inicial.
          </p>
          <div className="mt-5 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={this.handleRetry}
              className="mvz-btn-grad rounded-xl px-4 py-2.5 text-[12.5px] font-extrabold text-black"
            >
              Recarregar aba
            </button>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, errorMessage: '' });
                this.props.onGoHome();
              }}
              className="rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2.5 text-[12.5px] font-bold text-white hover:bg-white/10"
            >
              Ir para Início
            </button>
          </div>
        </div>
      );
    }

    return <React.Fragment key={this.state.retryNonce}>{this.props.children}</React.Fragment>;
  }
}
