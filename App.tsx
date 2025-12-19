
import React, { useState, useEffect, useRef } from 'react';
import { GoogleGenAI, LiveServerMessage, Modality } from '@google/genai';
import { CallState } from './types';
import { SANTA_PHONE_NUMBER, CALL_DURATION_LIMIT, ENDING_WARNING_TIME, SANTA_SYSTEM_INSTRUCTION, MODEL_NAME } from './constants';
import { decode, decodeAudioData, createPcmBlob, playTone } from './services/audioUtils';
import Waveform from './components/Waveform';

const App: React.FC = () => {
  const [callState, setCallState] = useState<CallState>(CallState.IDLE);
  const [timer, setTimer] = useState(0);
  const [micActive, setMicActive] = useState(true);
  const [santaLevel, setSantaLevel] = useState(0);
  const [userLevel, setUserLevel] = useState(0);
  const [errorMessage, setErrorMessage] = useState('');

  const audioContextRef = useRef<AudioContext | null>(null);
  const inputContextRef = useRef<AudioContext | null>(null);
  const nextStartTimeRef = useRef(0);
  const timerIntervalRef = useRef<NodeJS.Timeout | null>(null);
  const sourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const sessionPromiseRef = useRef<Promise<any> | null>(null);

  const initAudio = async () => {
    if (!audioContextRef.current) {
      audioContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 24000 });
    }
    if (!inputContextRef.current) {
      inputContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)({ sampleRate: 16000 });
    }
    
    if (audioContextRef.current.state === 'suspended') await audioContextRef.current.resume();
    if (inputContextRef.current.state === 'suspended') await inputContextRef.current.resume();
  };

  const handleDial = async () => {
    try {
      await initAudio();
      setCallState(CallState.DIALING);
      await playTone(audioContextRef.current!, 440, 523, 0.1);
      
      setCallState(CallState.RINGING);
      for (let i = 0; i < 3; i++) {
        if (callState === CallState.ERROR) break;
        await playTone(audioContextRef.current!, 400, 400, 1.0, 0.05);
        await new Promise(resolve => setTimeout(resolve, 1500));
      }

      startCall();
    } catch (err) {
      console.error("Dialing failed:", err);
      setCallState(CallState.ERROR);
      setErrorMessage("オーディオのじゅんび中にエラーがおきました。");
    }
  };

  const startCall = async () => {
    try {
      if (!process.env.API_KEY) throw new Error("APIキーが設定されていません。");
      
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ai = new GoogleGenAI({ apiKey: process.env.API_KEY });

      if (audioContextRef.current) playTone(audioContextRef.current, 880, 1000, 0.1, 0.1);

      const sessionPromise = ai.live.connect({
        model: MODEL_NAME,
        callbacks: {
          onopen: async () => {
            console.log('Gemini Live: Connected');
            setCallState(CallState.CONNECTED);
            startTimer();

            if (audioContextRef.current?.state === 'suspended') await audioContextRef.current.resume();
            if (inputContextRef.current?.state === 'suspended') await inputContextRef.current.resume();

            const source = inputContextRef.current!.createMediaStreamSource(stream);
            const scriptProcessor = inputContextRef.current!.createScriptProcessor(4096, 1, 1);
            
            scriptProcessor.onaudioprocess = (e) => {
              const inputData = e.inputBuffer.getChannelData(0);
              let sum = 0;
              for (let i = 0; i < inputData.length; i++) sum += inputData[i] * inputData[i];
              const level = Math.min(1, Math.sqrt(sum / inputData.length) * 5);
              setUserLevel(level);

              const pcmBlob = createPcmBlob(inputData);
              sessionPromiseRef.current?.then((session) => {
                session.sendRealtimeInput({ media: pcmBlob });
              }).catch(() => {});
            };

            source.connect(scriptProcessor);
            scriptProcessor.connect(inputContextRef.current!.destination);
          },
          onmessage: async (message: LiveServerMessage) => {
            const base64Audio = message.serverContent?.modelTurn?.parts?.[0]?.inlineData?.data;
            if (base64Audio && audioContextRef.current) {
              const ctx = audioContextRef.current;
              nextStartTimeRef.current = Math.max(nextStartTimeRef.current, ctx.currentTime);
              
              const audioBuffer = await decodeAudioData(decode(base64Audio), ctx, 24000, 1);
              const source = ctx.createBufferSource();
              source.buffer = audioBuffer;
              
              const analyzer = ctx.createAnalyser();
              analyzer.fftSize = 32;
              const dataArray = new Uint8Array(analyzer.frequencyBinCount);
              source.connect(analyzer);
              analyzer.connect(ctx.destination);
              
              const updateLevel = () => {
                if (source.buffer && sourcesRef.current.has(source)) {
                  analyzer.getByteFrequencyData(dataArray);
                  const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length;
                  setSantaLevel(avg / 255);
                  requestAnimationFrame(updateLevel);
                }
              };
              updateLevel();
              
              source.addEventListener('ended', () => {
                sourcesRef.current.delete(source);
                if (sourcesRef.current.size === 0) setSantaLevel(0);
              });

              source.start(nextStartTimeRef.current);
              nextStartTimeRef.current += audioBuffer.duration;
              sourcesRef.current.add(source);
            }

            if (message.serverContent?.interrupted) {
              sourcesRef.current.forEach(s => {
                try { s.stop(); } catch (e) {}
              });
              sourcesRef.current.clear();
              nextStartTimeRef.current = 0;
              setSantaLevel(0);
            }
          },
          onerror: (e) => {
            console.error('Gemini Live API Error:', e);
            setErrorMessage('サンタさんとのつうしんが切れちゃったみたい。もういちどかけてみてね。');
            setCallState(CallState.ERROR);
          },
          onclose: (e) => {
            console.log('Gemini Live: Closed');
            if (callState === CallState.CONNECTED) {
              setCallState(CallState.ENDED);
            }
          }
        },
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: { 
              prebuiltVoiceConfig: { voiceName: 'Charon' } 
            } 
          },
          systemInstruction: SANTA_SYSTEM_INSTRUCTION.trim(),
        }
      });
      sessionPromiseRef.current = sessionPromise;
    } catch (err: any) {
      console.error("StartCall Failure:", err);
      setErrorMessage(err?.message || 'マイクの使用を許可して、サンタさんとお話ししよう！');
      setCallState(CallState.ERROR);
    }
  };

  const startTimer = () => {
    setTimer(0);
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    timerIntervalRef.current = setInterval(() => {
      setTimer(prev => {
        if (prev >= CALL_DURATION_LIMIT) {
          endCall();
          return prev;
        }
        return prev + 1;
      });
    }, 1000);
  };

  const endCall = () => {
    if (timerIntervalRef.current) clearInterval(timerIntervalRef.current);
    sessionPromiseRef.current?.then(session => {
      try { session.close(); } catch (e) {}
    });

    setCallState(CallState.ENDED);
    if (audioContextRef.current) playTone(audioContextRef.current, 523, 440, 0.5, 0.05);
  };

  const formatTime = (seconds: number) => {
    const m = Math.floor(seconds / 60);
    const s = seconds % 60;
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const renderContent = () => {
    switch (callState) {
      case CallState.IDLE:
        return (
          <div className="flex flex-col items-center justify-center h-full p-8 animate-fadeIn bg-black/80 backdrop-blur-sm rounded-[2.5rem] m-4 border border-white/10 shadow-[0_0_60px_rgba(0,0,0,0.8)]">
            <div className="w-40 h-40 bg-red-600 rounded-full flex items-center justify-center mb-8 shadow-[0_0_50px_rgba(220,38,38,0.5)] border-4 border-white/30 animate-bounce">
              <span className="text-7xl">🎅</span>
            </div>
            <h1 className="text-5xl font-bold mb-4 text-white drop-shadow-lg text-center leading-tight">
              サンタさん<br/>でんわ
            </h1>
            <p className="text-xl text-red-100/80 mb-12 text-center">サンタさんにクリスマスの<br/>お願いを伝えよう！</p>
            
            <div className="bg-white/5 backdrop-blur-lg rounded-3xl p-6 w-full max-w-xs text-center border border-white/10 mb-12 magic-glow">
              <p className="text-xs uppercase tracking-widest text-red-300 mb-1 font-bold">ほっきょく直通</p>
              <p className="text-2xl font-mono text-yellow-400">{SANTA_PHONE_NUMBER}</p>
            </div>

            <button
              onClick={handleDial}
              className="group relative flex items-center justify-center w-24 h-24 bg-green-500 hover:bg-green-400 rounded-full transition-all duration-300 shadow-[0_0_40px_rgba(34,197,94,0.6)] active:scale-95"
            >
               <svg className="w-12 h-12 text-white" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/>
               </svg>
            </button>
            <p className="mt-6 text-sm text-white/40">※マイクを使います</p>
          </div>
        );

      case CallState.DIALING:
      case CallState.RINGING:
        return (
          <div className="flex flex-col items-center justify-center h-full p-8 bg-black/60 backdrop-blur-md rounded-[2.5rem] m-4 border border-white/5">
            <div className="relative mb-12">
               <div className="absolute inset-0 bg-white/10 rounded-full animate-ping"></div>
               <div className="relative w-48 h-48 bg-white/5 rounded-full flex items-center justify-center border-2 border-white/20 backdrop-blur-sm">
                 <span className="text-8xl">🎅</span>
               </div>
            </div>
            <h2 className="text-3xl font-bold mb-2">サンタさん</h2>
            <p className="text-yellow-400 text-xl animate-pulse font-bold">北極へつながっています...</p>
            
            <button
              onClick={() => {
                sessionPromiseRef.current?.then(s => s.close());
                setCallState(CallState.IDLE);
                window.location.reload(); 
              }}
              className="mt-24 w-20 h-20 bg-red-600 rounded-full flex items-center justify-center active:scale-90 transition-transform shadow-xl"
            >
              <svg className="w-10 h-10 text-white rotate-[135deg]" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/>
               </svg>
            </button>
          </div>
        );

      case CallState.CONNECTED:
        return (
          <div className="flex flex-col h-full relative overflow-hidden bg-black/50">
            <div className="p-8 text-center z-10 bg-gradient-to-b from-black/80 to-transparent">
              <p className="text-sm uppercase tracking-widest text-green-400 font-bold mb-1 animate-pulse">● つうわ中</p>
              <h2 className="text-3xl font-bold text-white drop-shadow-md">サンタクロース</h2>
              <p className="font-mono text-2xl mt-2 tabular-nums text-yellow-300">{formatTime(timer)}</p>
            </div>

            <div className="flex-1 flex flex-col items-center justify-center p-8 z-10">
              <div className="relative mb-8">
                <div 
                  className="w-56 h-56 bg-red-600/30 rounded-full flex items-center justify-center border-4 border-white/40 shadow-[0_0_80px_rgba(255,255,255,0.15)] transition-transform duration-75"
                  style={{ transform: `scale(${1 + santaLevel * 0.4})` }}
                >
                  <span className="text-9xl">🎅</span>
                </div>
                <div className="absolute bottom-4 right-6 w-8 h-8 bg-green-500 rounded-full border-4 border-black animate-pulse shadow-lg"></div>
              </div>

              <div className="w-full max-w-xs mb-10 bg-white/5 p-6 rounded-3xl border border-white/5">
                <p className="text-center text-xs text-red-200 mb-3 font-bold">サンタさんのこえ</p>
                <Waveform isActive={santaLevel > 0.01} level={santaLevel} color="#fbbf24" />
              </div>

              <div className="w-full max-w-[140px]">
                <p className="text-center text-[10px] text-green-400 mb-2 font-bold uppercase">きみのこえ</p>
                <Waveform isActive={userLevel > 0.01} level={userLevel} color="#4ade80" />
              </div>
            </div>

            <div className="p-12 pb-24 flex justify-center items-center gap-14 z-10 bg-gradient-to-t from-black/80 to-transparent">
              <button 
                onClick={() => setMicActive(!micActive)}
                className={`w-16 h-16 rounded-full flex items-center justify-center transition-all shadow-lg ${micActive ? 'bg-white/10 hover:bg-white/20' : 'bg-red-500 animate-pulse'}`}
              >
                {micActive ? (
                  <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24"><path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/><path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/></svg>
                ) : (
                  <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24"><path d="M19 11h-1.7c0 .74-.16 1.43-.43 2.05l1.23 1.23c.56-.98.9-2.09.9-3.28zm-4.02.17c0-.06.02-.11.02-.17V5c0-1.66-1.34-3-3-3S9 3.34 9 5v.17l5.98 6zm-1.1 4.5c-.25.03-.52.05-.79.05l-1.09-.11c-1.64-.17-3.11-.93-4.21-2.05L6.34 11.1c.32 1.43 1.06 2.67 2.08 3.59V17h2v3h2v-3c1.02-.1 1.97-.4 2.82-.87l-1.36-1.36zM4.41 2.86L3 4.27l14.46 14.46 1.41-1.42L4.41 2.86z"/></svg>
                )}
              </button>

              <button
                onClick={endCall}
                className="w-24 h-24 bg-red-600 hover:bg-red-500 rounded-full flex items-center justify-center shadow-[0_0_40px_rgba(220,38,38,0.6)] active:scale-95 transition-all border-4 border-white/20"
              >
                 <svg className="w-12 h-12 text-white rotate-[135deg]" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M6.62 10.79c1.44 2.83 3.76 5.14 6.59 6.59l2.2-2.2c.27-.27.67-.36 1.02-.24 1.12.37 2.33.57 3.57.57.55 0 1 .45 1 1V20c0 .55-.45 1-1 1-9.39 0-17-7.61-17-17 0-.55.45-1 1-1h3.5c.55 0 1 .45 1 1 0 1.25.2 2.45.57 3.57.11.35.03.74-.25 1.02l-2.2 2.2z"/>
                 </svg>
              </button>

              <button className="w-16 h-16 bg-white/10 hover:bg-white/20 rounded-full flex items-center justify-center transition-all shadow-lg">
                <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24"><path d="M12 3v10.55c-.59-.34-1.27-.55-2-.55-2.21 0-4 1.79-4 4s1.79 4 4 4 4-1.79 4-4V7h4V3h-6z"/></svg>
              </button>
            </div>

            {CALL_DURATION_LIMIT - timer <= ENDING_WARNING_TIME && (
              <div className="absolute top-32 left-1/2 -translate-x-1/2 bg-yellow-400 px-6 py-2 rounded-full text-sm font-bold text-red-900 shadow-[0_0_20px_rgba(250,204,21,0.5)] animate-bounce z-20">
                もうすぐお別れの時間だよ
              </div>
            )}
          </div>
        );

      case CallState.ENDED:
        return (
          <div className="flex flex-col items-center justify-center h-full p-8 animate-fadeIn bg-black/80 backdrop-blur-md rounded-[2.5rem] m-4 border border-white/10">
            <h2 className="text-4xl font-bold mb-8 text-white drop-shadow-lg">お話しおわり</h2>
            <div className="bg-white/5 backdrop-blur-md rounded-[2.5rem] p-10 w-full max-w-sm border border-white/10 mb-8 shadow-2xl">
              <div className="flex justify-between items-center mb-6">
                <span className="text-red-200 font-bold">お話ししたじかん</span>
                <span className="font-mono text-2xl text-yellow-300">{formatTime(timer)}</span>
              </div>
              <div className="flex justify-between items-center mb-8 border-b border-white/10 pb-6">
                <span className="text-red-200 font-bold">あいて</span>
                <span className="font-bold text-xl text-white">サンタクロース</span>
              </div>
              <p className="text-lg text-center leading-relaxed text-red-100 italic">
                「ホッホッホ！きみとお話しできて、とってもうれしかったよ。いい子にしててね！」
              </p>
            </div>
            
            <div className="flex flex-col gap-4 w-full max-w-xs">
              <button
                onClick={() => window.location.reload()}
                className="w-full py-5 bg-red-600 hover:bg-red-500 rounded-full font-bold text-xl shadow-[0_10px_30px_rgba(220,38,38,0.4)] transition-all active:scale-95"
              >
                もういちど かける
              </button>
              <button
                onClick={() => setCallState(CallState.IDLE)}
                className="w-full py-5 bg-white/10 hover:bg-white/20 rounded-full font-bold text-lg border border-white/10 transition-all"
              >
                ホームへもどる
              </button>
            </div>
          </div>
        );

      case CallState.ERROR:
        return (
          <div className="flex flex-col items-center justify-center h-full p-8 text-center bg-black/80 backdrop-blur-md rounded-[2.5rem] m-4 border border-white/10">
             <div className="w-24 h-24 bg-yellow-400/10 rounded-full flex items-center justify-center mb-8 animate-pulse">
               <span className="text-5xl">🎄</span>
             </div>
             <h2 className="text-2xl font-bold mb-4 text-white">ごめんね...</h2>
             <p className="text-red-100 mb-10 text-lg leading-relaxed">{errorMessage}</p>
             <button
               onClick={() => window.location.reload()}
               className="px-12 py-5 bg-white/10 hover:bg-white/20 rounded-full font-bold text-xl transition-all shadow-lg border border-white/10"
             >
               やりなおす
             </button>
          </div>
        );
      default:
        return null;
    }
  };

  return (
    <div className="relative h-full w-full max-w-md mx-auto shadow-2xl bg-gradient-to-b from-[#7f1d1d] to-[#450a0a] overflow-hidden select-none touch-none border-x border-white/10 flex flex-col">
      <div className="absolute top-[-15%] left-[-15%] w-[60%] h-[60%] bg-white/5 blur-[120px] rounded-full pointer-events-none"></div>
      <div className="absolute bottom-[-15%] right-[-15%] w-[60%] h-[60%] bg-yellow-500/5 blur-[120px] rounded-full pointer-events-none"></div>
      
      <div className="relative z-10 flex-1 flex flex-col py-6">
        {renderContent()}
      </div>
      
      <div className="relative z-10 pb-6 text-center text-[10px] uppercase tracking-[0.3em] text-white/20 font-bold pointer-events-none">
        North Pole Magic Hotline v3.1
      </div>
    </div>
  );
};

export default App;
