// audiotap — capte le son système du Mac (Core Audio process tap, macOS 14.4+)
// et l'écrit sur stdout en PCM16 mono 24 kHz, par blocs de 100 ms. Les logs vont sur stderr.
// Repris de Souffleur. Lancé par Présence (src/systemAudio.ts).
import AudioToolbox
import CoreAudio
import Foundation

func log(_ s: String) { FileHandle.standardError.write("audiotap: \(s)\n".data(using: .utf8)!) }

// MARK: - Capture audio système (Core Audio process tap, macOS 14.4+)

final class SystemAudioTap {
    private var tapID = AudioObjectID(kAudioObjectUnknown)
    private var aggID = AudioObjectID(kAudioObjectUnknown)
    private var procID: AudioDeviceIOProcID?
    private let queue = DispatchQueue(label: "audio", qos: .userInteractive)
    private var srcRate: Double = 48000

    private func updateRate(reason: String) {
        var rate: Float64 = 0
        var size = UInt32(MemoryLayout<Float64>.size)
        var addr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyNominalSampleRate,
                                              mScope: kAudioObjectPropertyScopeGlobal,
                                              mElement: kAudioObjectPropertyElementMain)
        let e1 = AudioObjectGetPropertyData(aggID, &addr, 0, nil, &size, &rate)
        var fmt = AudioStreamBasicDescription()
        size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        addr.mSelector = kAudioTapPropertyFormat
        let e2 = AudioObjectGetPropertyData(tapID, &addr, 0, nil, &size, &fmt)
        log("Fréquence (\(reason)): agrégé=\(e1 == noErr ? rate : -1) Hz, tap=\(e2 == noErr ? fmt.mSampleRate : -1) Hz")
        if e1 == noErr, rate > 0 { srcRate = rate; pos = 0 }
        else if e2 == noErr, fmt.mSampleRate > 0 { srcRate = fmt.mSampleRate; pos = 0 }
    }
    private var pos: Double = 0
    private var lastSample: Float = 0
    private var pending = [Int16]()
    private var peak: Float = 0
    private var lastPeakLog = Date()
    let onPCM: (Data) -> Void   // PCM16 mono 24 kHz, ~100 ms par bloc

    init(onPCM: @escaping (Data) -> Void) { self.onPCM = onPCM }

    func start() throws {
        let desc = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        desc.uuid = UUID()
        desc.isPrivate = true
        desc.muteBehavior = .unmuted
        var err = AudioHardwareCreateProcessTap(desc, &tapID)
        guard err == noErr else { throw NSError(domain: "AudioHardwareCreateProcessTap", code: Int(err)) }

        var fmt = AudioStreamBasicDescription()
        var size = UInt32(MemoryLayout<AudioStreamBasicDescription>.size)
        var addr = AudioObjectPropertyAddress(mSelector: kAudioTapPropertyFormat,
                                              mScope: kAudioObjectPropertyScopeGlobal,
                                              mElement: kAudioObjectPropertyElementMain)
        err = AudioObjectGetPropertyData(tapID, &addr, 0, nil, &size, &fmt)
        if err == noErr, fmt.mSampleRate > 0 { srcRate = fmt.mSampleRate }
        log("Tap format: \(fmt.mSampleRate) Hz, \(fmt.mChannelsPerFrame) ch, flags \(fmt.mFormatFlags)")

        var outID = AudioObjectID(0)
        size = UInt32(MemoryLayout<AudioObjectID>.size)
        addr.mSelector = kAudioHardwarePropertyDefaultSystemOutputDevice
        AudioObjectGetPropertyData(AudioObjectID(kAudioObjectSystemObject), &addr, 0, nil, &size, &outID)
        var uidRef: Unmanaged<CFString>?
        size = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        addr.mSelector = kAudioDevicePropertyDeviceUID
        err = AudioObjectGetPropertyData(outID, &addr, 0, nil, &size, &uidRef)
        guard err == noErr, let outUID = uidRef?.takeRetainedValue() as String? else {
            throw NSError(domain: "OutputDeviceUID", code: Int(err))
        }
        log("Sortie audio: \(outUID)")

        let agg: [String: Any] = [
            kAudioAggregateDeviceNameKey: "Presence-Tap",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceMainSubDeviceKey: outUID,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceSubDeviceListKey: [[kAudioSubDeviceUIDKey: outUID]],
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true,
                                               kAudioSubTapUIDKey: desc.uuid.uuidString]],
        ]
        err = AudioHardwareCreateAggregateDevice(agg as CFDictionary, &aggID)
        guard err == noErr else { throw NSError(domain: "AudioHardwareCreateAggregateDevice", code: Int(err)) }

        // La vraie fréquence est celle du périphérique agrégé (ex. AirPods en mode appel = 16/24 kHz),
        // pas forcément celle annoncée par le tap. On la lit et on suit ses changements.
        updateRate(reason: "démarrage")
        var rateAddr = AudioObjectPropertyAddress(mSelector: kAudioDevicePropertyNominalSampleRate,
                                                  mScope: kAudioObjectPropertyScopeGlobal,
                                                  mElement: kAudioObjectPropertyElementMain)
        AudioObjectAddPropertyListenerBlock(aggID, &rateAddr, queue) { [weak self] _, _ in
            self?.updateRate(reason: "changement")
        }
        var fmtAddr = AudioObjectPropertyAddress(mSelector: kAudioTapPropertyFormat,
                                                 mScope: kAudioObjectPropertyScopeGlobal,
                                                 mElement: kAudioObjectPropertyElementMain)
        AudioObjectAddPropertyListenerBlock(tapID, &fmtAddr, queue) { [weak self] _, _ in
            self?.updateRate(reason: "format du tap")
        }

        err = AudioDeviceCreateIOProcIDWithBlock(&procID, aggID, queue) { [weak self] _, inData, _, _, _ in
            self?.process(inData)
        }
        guard err == noErr else { throw NSError(domain: "AudioDeviceCreateIOProcIDWithBlock", code: Int(err)) }
        err = AudioDeviceStart(aggID, procID)
        guard err == noErr else { throw NSError(domain: "AudioDeviceStart", code: Int(err)) }
        log("Capture audio démarrée")
    }

    func stop() {
        if let p = procID { AudioDeviceStop(aggID, p); AudioDeviceDestroyIOProcID(aggID, p) }
        if aggID != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(aggID) }
        if tapID != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tapID) }
    }

    private func process(_ abl: UnsafePointer<AudioBufferList>) {
        let bufs = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: abl))
        guard bufs.count > 0 else { return }
        var mono = [Float]()
        if bufs.count == 1 {
            let b = bufs[0]
            let ch = max(Int(b.mNumberChannels), 1)
            guard let p = b.mData?.assumingMemoryBound(to: Float.self) else { return }
            let frames = Int(b.mDataByteSize) / 4 / ch
            mono.reserveCapacity(frames)
            for i in 0..<frames {
                var s: Float = 0
                for c in 0..<ch { s += p[i * ch + c] }
                mono.append(s / Float(ch))
            }
        } else {
            let frames = Int(bufs[0].mDataByteSize) / 4
            mono = [Float](repeating: 0, count: frames)
            for b in bufs {
                guard let p = b.mData?.assumingMemoryBound(to: Float.self) else { continue }
                for i in 0..<min(frames, Int(b.mDataByteSize) / 4) { mono[i] += p[i] }
            }
            let n = Float(bufs.count)
            for i in 0..<frames { mono[i] /= n }
        }
        guard !mono.isEmpty else { return }
        for v in mono { peak = max(peak, abs(v)) }

        // Rééchantillonnage linéaire vers 24 kHz
        let ratio = srcRate / 24000.0
        while true {
            let i0 = Int(floor(pos))
            if i0 + 1 >= mono.count { break }
            let frac = Float(pos - Double(i0))
            let a = i0 < 0 ? lastSample : mono[i0]
            let v = a + (mono[i0 + 1] - a) * frac
            pending.append(Int16(max(-1, min(1, v)) * 32767))
            pos += ratio
        }
        pos -= Double(mono.count)
        lastSample = mono[mono.count - 1]

        if pending.count >= 2400 {
            let data = pending.withUnsafeBufferPointer { Data(buffer: $0) }
            pending.removeAll(keepingCapacity: true)
            onPCM(data)
        }
    }
}

setvbuf(stdout, nil, _IONBF, 0)
let out = FileHandle.standardOutput
let tap = SystemAudioTap { data in out.write(data) }
do { try tap.start() } catch { log("ERREUR \(error)"); exit(1) }
signal(SIGTERM) { _ in exit(0) }
signal(SIGPIPE) { _ in exit(0) }
atexit { tap.stop() }
dispatchMain()
