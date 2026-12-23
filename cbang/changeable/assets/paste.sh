# The pictures in the clipboard. They are written to $1-0, $1-1 and so on, and for each a line is printed:
# png, jpg, gif or webp, a tab, and its name if it is a file's. "!..." says what is wrong with them instead.
# With $2 the terminal gave us what is in the clipboard, in $1.tmp: heic, list (of files; "-": no pictures among them) or picture.
o=$1 t=$1.tmp k=0
mkdir -p "${o%/*}"; find "${o%/*}" -type f -mmin +1440 -delete
bad() { printf '!%s\n' "$1"; rm -f "$t"; exit; }
kind() {
	case $(head -c 12 "$1" | od -An -v -tx1 | tr -d ' \n') in
	89504e470d0a1a0a*) echo png ;;
	ffd8ff*) echo jpg ;;
	474946383[79]61*) echo gif ;;
	52494646????????57454250) echo webp ;;
	????????6674797068656963|????????6674797068656978|????????667479706865696d|????????6674797068656973) echo heic ;;
	????????6674797068657663|????????6674797068657678|????????667479706d696631|????????667479706d736631) echo heic ;;
	esac
}
take() { # FILE NAME
	[ -f "$1" ] || bad "$2 is not a regular file"
	[ "$(wc -c <"$1")" -le 52428800 ] || bad "${2:-The picture} exceeds the 50 MB limit"
	y=$(kind "$1") n=$2
	case $y in
	'') bad "$2 is not a PNG, JPEG, GIF, WebP or HEIC image" ;;
	heic)
		if [ "$(uname)" = Darwin ]; then
			cp "$1" "$t.heic"; sips -s format jpeg -s formatOptions 85 "$t.heic" --out "$o-$k" >/dev/null 2>&1; r=$?; rm -f "$t.heic"
			[ $r = 0 ] || bad 'Could not convert the HEIC photo with sips.'
		else
			magick "heic:$1[0]" -auto-orient -resize '4096x4096>' -background white -alpha remove -strip -quality 85 "jpeg:$o-$k" 2>/dev/null ||
				bad 'Could not decode the HEIC photo. ImageMagick with libheif support is required.'
		fi
		y=jpg; [ -z "$n" ] || n=${n%.*}.jpg ;;
	*) cp "$1" "$o-$k" ;;
	esac
	printf '%s\t%s\n' "$y" "$n"; k=$((k + 1))
}
picture() { case $1 in *.[pP][nN][gG]|*.[jJ][pP][gG]|*.[jJ][pP][eE][gG]|*.[gG][iI][fF]|*.[wW][eE][bB][pP]|*.[hH][eE][iI][cCfF]) ;; *) return 1 ;; esac; }
files() { # the pictures among the files listed in $t
	while IFS= read -r u || [ -n "$u" ]; do
		u=${u%"$(printf '\r')"}
		case $u in file://*) ;; *) continue ;; esac
		u=/${u#file://*/}; u=$(printf '%s' "$u" | sed 's/\\/\\\\/g; s/%\([0-9A-Fa-f][0-9A-Fa-f]\)/\\x\1/g'); p=$(printf '%b' "$u")
		picture "$p" || continue
		[ -z "$SSH_CONNECTION$SSH_TTY" ] || bad 'Cannot read a copied file from the computer running the terminal over SSH; copy the image itself or use /upload.'
		take "$p" "${p##*/}"
	done <"$t"
	[ $k -gt 0 ]
}
case $2 in
list) files || echo -; rm -f "$t"; exit ;;
heic|picture) take "$t" ''; rm -f "$t"; exit ;;
esac
if [ "$(uname)" = Darwin ]; then
	p=$(osascript -e 'POSIX path of (the clipboard as alias)' 2>/dev/null)
	case $p in
	''|*/) ;;
	*) picture "$p" || bad "${p##*/} is not an image; send files with /upload."; take "$p" "${p##*/}"; exit ;;
	esac
	f=$(osascript - "$t" <<'S' 2>/dev/null
on run argv
	try
		set imageData to the clipboard as «class PNGf»
		set imageFormat to "png"
	on error
		try
			set imageData to the clipboard as TIFF picture
			set imageFormat to "tiff"
		on error
			return "none"
		end try
	end try
	set outputFile to open for access POSIX file (item 1 of argv) with write permission
	set eof outputFile to 0
	write imageData to outputFile
	close access outputFile
	return imageFormat
end run
S
	)
	case $f in
	png) take "$t" '' ;;
	tiff) sips -s format png "$t" --out "$t.png" >/dev/null 2>&1 && take "$t.png" ''; rm -f "$t.png" ;;
	esac
	rm -f "$t"; exit
fi
if [ -n "$WAYLAND_DISPLAY" ] && command -v wl-paste >/dev/null; then
	types=$(wl-paste --list-types 2>/dev/null); get() { wl-paste --type "$1" >"$t" 2>/dev/null && [ -s "$t" ]; }
else
	types=$(xclip -selection clipboard -t TARGETS -o 2>/dev/null); get() { xclip -selection clipboard -t "$1" -o >"$t" 2>/dev/null && [ -s "$t" ]; }
fi
has() { printf '%s\n' "$types" | grep -qxF "$1"; }
for y in image/heic image/heif image/heic-sequence image/heif-sequence; do
	if has $y; then get $y || bad "Could not read the clipboard's $y photo"; take "$t" ''; rm -f "$t"; exit; fi
done
for y in text/uri-list x-special/gnome-copied-files; do if has $y && get $y && files; then rm -f "$t"; exit; fi; done
for y in png jpeg gif webp; do
	# some say it is PNG and give something else
	if has image/$y && get image/$y && [ "$(kind "$t" | sed s/jpg/jpeg/)" = $y ]; then take "$t" ''; break; fi
done
rm -f "$t"
