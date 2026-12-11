// Animation Master: Toggle Onion Skin. Assign a key in Edit > Keyboard Shortcuts > File > Scripts.
$.evalFile(new File(Folder.userData + "/Adobe/CEP/extensions/com.animationmaster.panel/jsx/engine.jsx"));
(function () {
    var reply = eval("(" + AM.call("setOnion", { toggle: true }) + ")");
    if (!reply.ok) alert(reply.error, "Animation Master");
})();
